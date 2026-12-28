using System.Net;
using System.Net.WebSockets;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Ferry.Server.Auth;
using Ferry.Server.Data;
using Ferry.Server.Endpoints;
using Ferry.Server.WebSockets;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Data.Sqlite;
using Xunit;

namespace Ferry.Server.Tests;

public sealed class EndpointTests : IAsyncLifetime
{
    private readonly string _tempDir = Path.Combine(Path.GetTempPath(), "ferry-endpoint-test-" + Guid.NewGuid().ToString("N"));
    private readonly CancellationTokenSource _deadline = new(TimeSpan.FromSeconds(20));
    private FerryDatabase _db = null!;
    private FerryAuth _auth = null!;
    private FerryWebSocketHub _hub = null!;
    private FerryEndpoints _endpoints = null!;

    public Task InitializeAsync()
    {
        _db = new FerryDatabase(_tempDir);
        _auth = new FerryAuth(_tempDir);
        _hub = new FerryWebSocketHub(_auth);
        _endpoints = new FerryEndpoints(_db, _auth, _hub, new FerryServerConfig { Port = 12345 });
        return Task.CompletedTask;
    }

    public async Task DisposeAsync()
    {
        await _hub.DisposeAsync();
        _db.Dispose();
        using var pool = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = Path.Combine(_tempDir, "flow.db"),
            Mode = SqliteOpenMode.ReadWriteCreate,
        }.ConnectionString);
        SqliteConnection.ClearPool(pool);
        _deadline.Dispose();
        Directory.Delete(_tempDir, recursive: true);
    }

    [Fact]
    public async Task InvalidLoopbackOrigin_RejectsPrivateHttpAndSocket_AndHidesPairingLink()
    {
        var messages = Request("GET", "/api/messages");
        messages.Request.Headers.Origin = "null";
        await _endpoints.HandleRequestAsync(messages);
        Assert.Equal(401, messages.Response.StatusCode);
        Assert.Equal("pairing required", ReadResponse(messages).GetProperty("error").GetString());

        var info = Request("GET", "/api/info");
        info.Request.Headers.Origin = "null";
        await _endpoints.HandleRequestAsync(info);
        Assert.Equal(200, info.Response.StatusCode);
        var response = ReadResponse(info);
        Assert.Equal(JsonValueKind.Null, response.GetProperty("primary").ValueKind);
        Assert.False(response.GetProperty("auth").GetProperty("paired").GetBoolean());
        foreach (var url in response.GetProperty("urls").EnumerateArray())
        {
            Assert.DoesNotContain("?token=", url.GetString());
        }

        var socket = new TestSocket();
        var (request, upgrade) = SocketRequest(socket);
        request.Request.Headers.Origin = "null";
        await _endpoints.HandleRequestAsync(request);
        Assert.False(upgrade.Accepted.Task.IsCompleted);
        socket.Dispose();
    }

    [Theory]
    [InlineData("fail")]
    [InlineData("cancel")]
    [InlineData("cancel after the last byte")]
    public async Task InterruptedUpload_RemovesPartialFile(string how)
    {
        using var abort = CancellationTokenSource.CreateLinkedTokenSource(_deadline.Token);
        var request = Request("POST", "/api/upload");
        request.RequestAborted = abort.Token;
        request.Request.Body = new InterruptedUploadBody(how == "fail" ? null : abort, throws: how != "cancel after the last byte");

        await _endpoints.HandleRequestAsync(request);

        Assert.Empty(Directory.EnumerateFiles(_db.FilesDir));
        Assert.Empty(_db.ListMessages());
    }

    [Fact]
    public async Task ResponseFailureAfterUploadCommit_PreservesFile()
    {
        var request = Request("POST", "/api/upload");
        request.Request.Body = new MemoryStream([1, 2, 3]);
        request.Response.Body = new FailedResponseBody();

        await Assert.ThrowsAsync<IOException>(() => _endpoints.HandleRequestAsync(request));

        var row = Assert.Single(_db.ListMessages());
        var path = Assert.Single(Directory.EnumerateFiles(_db.FilesDir));
        Assert.Equal(row.StoredName, Path.GetFileName(path));
        Assert.Equal(new byte[] { 1, 2, 3 }, await File.ReadAllBytesAsync(path, _deadline.Token));
    }

    [Fact]
    public async Task ConcurrentPinRequests_KeepAtMostFiveRowsPinned()
    {
        var rows = Enumerable.Range(0, 24).Select(i => _db.InsertTextMessage("sender", "Laptop", $"message {i}", i)).ToArray();
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var updates = rows.Select(async row =>
        {
            var request = Request("PUT", $"/api/messages/{row.Id}/pin");
            request.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes("""{"pinned":true}"""));
            await start.Task;
            await _endpoints.HandleRequestAsync(request);
            Assert.Equal(200, request.Response.StatusCode);
        }).ToArray();
        start.SetResult();
        await Task.WhenAll(updates).WaitAsync(_deadline.Token);

        var allPins = _db.ListMessages().Where(row => row.PinnedAt != null).ToArray();
        Assert.Equal(5, allPins.Length);
        Assert.Equal(5, allPins.Select(row => row.PinnedAt).Distinct().Count());
    }

    [Fact]
    public async Task FailedEviction_RollsBackTheNewPin()
    {
        for (var i = 0; i < 5; i++)
        {
            var row = _db.InsertTextMessage("sender", "Laptop", $"message {i}", i);
            _db.SetPin(row.Id, pinned: true, now: i);
        }
        var before = _db.ListPins();
        var rejected = _db.InsertTextMessage("sender", "Laptop", "sixth pin", 10);
        using (var connection = new SqliteConnection($"Data Source={Path.Combine(_tempDir, "flow.db")};Pooling=False"))
        {
            connection.Open();
            using var command = connection.CreateCommand();
            command.CommandText = """
                CREATE TRIGGER reject_eviction BEFORE UPDATE OF pinned_at ON messages
                WHEN OLD.pinned_at IS NOT NULL AND NEW.pinned_at IS NULL
                BEGIN
                    SELECT RAISE(ABORT, 'eviction rejected');
                END;
                """;
            command.ExecuteNonQuery();
        }

        var request = Request("PUT", $"/api/messages/{rejected.Id}/pin");
        request.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes("""{"pinned":true}"""));
        await _endpoints.HandleRequestAsync(request);

        Assert.Equal(500, request.Response.StatusCode);
        Assert.Equal(before, _db.ListPins());
    }

    [Fact]
    public async Task ConcurrentPosts_ReachSocketsInDatabaseOrder()
    {
        await AssertConcurrentMessagesInOrder(upload: false);
    }

    [Fact]
    public async Task ConcurrentUploads_PublishStorageWithEachMessage()
    {
        await AssertConcurrentMessagesInOrder(upload: true);
    }

    private async Task AssertConcurrentMessagesInOrder(bool upload)
    {
        using var socket = new TestSocket();
        var session = Connect(socket);
        await ExpectFrame(socket, "presence");
        const int senders = 8, posts = 3, batches = 16;
        var ids = new List<long>();
        // Drain each batch before the next. Even uploads enqueue at most 48 frames per batch.
        for (var batch = 0; batch < batches; batch++)
        {
            using var start = new Barrier(senders);
            var sending = Task.WhenAll(Enumerable.Range(0, senders).Select(_ => Task.Factory.StartNew(async () =>
            {
                start.SignalAndWait(_deadline.Token);
                for (var i = 0; i < posts; i++)
                {
                    var request = Request("POST", upload ? "/api/upload" : "/api/messages");
                    request.Request.Body = new MemoryStream(upload ? [1] : """{"text":"hello"}"""u8.ToArray());
                    await _endpoints.HandleRequestAsync(request);
                    Assert.Equal(200, request.Response.StatusCode);
                }
            }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default).Unwrap()));

            await sending.WaitAsync(_deadline.Token);
            for (var i = 0; i < senders * posts; i++)
            {
                ids.Add((await ExpectFrame(socket, "message")).GetProperty("message").GetProperty("id").GetInt64());
                if (upload)
                {
                    var storage = (await ExpectFrame(socket, "storage")).GetProperty("storage");
                    Assert.Equal(ids.Count, storage.GetProperty("fileCount").GetInt64());
                }
            }
        }
        Assert.Equal(_db.ListMessages().Select(row => row.Id).Order(), ids);
        await _hub.DisposeAsync();
        await session.WaitAsync(_deadline.Token);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DeleteAndCleanup_WaitForPendingMessageBroadcast(bool cleanup)
    {
        using var socket = new TestSocket();
        var session = Connect(socket);
        await ExpectFrame(socket, "presence");

        var file = _db.InsertFileMessage("sender", "Laptop", "old.txt", "old.txt", 1, 0);
        var id = cleanup ? file.Id : file.Id + 1;
        var post = Request("POST", "/api/messages");
        post.Request.Body = new MemoryStream("""{"text":"hello"}"""u8.ToArray());
        var remove = cleanup ? Request("POST", "/api/cleanup") : Request("DELETE", "/api/messages");
        remove.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(cleanup ? """{"days":1}""" : $$"""{"ids":[{{id}}]}"""));

        // Hold the hub gate so the post can insert its row but cannot queue its frame yet.
        var hubGate = typeof(FerryWebSocketHub).GetField("_lock", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(_hub)!;
        var postDone = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var removeDone = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var posting = StartRequest(post, postDone);
        var removing = StartRequest(remove, removeDone);
        bool inserted, waiting, stillVisible;
        lock (hubGate)
        {
            posting.Start();
            inserted = SpinWait.SpinUntil(() => _db.GetMessage(file.Id + 1) != null, TimeSpan.FromSeconds(5));

            removing.Start();
            waiting = SpinWait.SpinUntil(() =>
                (removing.ThreadState & ThreadState.WaitSleepJoin) != 0 || removeDone.Task.IsCompleted, TimeSpan.FromSeconds(5));
            stillVisible = _db.GetMessage(id) is { Deleted: false };
        }

        await Task.WhenAll(postDone.Task, removeDone.Task).WaitAsync(_deadline.Token);
        Assert.True(inserted);
        Assert.True(waiting);
        Assert.True(stillVisible, "The row changed before the pending message frame was queued.");
        Assert.Equal(200, post.Response.StatusCode);
        Assert.Equal(200, remove.Response.StatusCode);
        await ExpectFrame(socket, "message");
        Assert.Equal(1, (await ExpectFrame(socket, "cleanup")).GetProperty("removed").GetInt32());
        await _hub.DisposeAsync();
        await session.WaitAsync(_deadline.Token);

        Thread StartRequest(DefaultHttpContext request, TaskCompletionSource done) => new(() =>
        {
            try
            {
                _endpoints.HandleRequestAsync(request).GetAwaiter().GetResult();
                done.SetResult();
            }
            catch (Exception ex)
            {
                done.SetException(ex);
            }
        }) { IsBackground = true };
    }

    [Fact]
    public async Task SocketBroadcasts_KeepTheSameOrderAcrossConcurrentCallers()
    {
        var first = new TestSocket();
        var second = new TestSocket();
        var firstSession = Connect(first);
        var secondSession = Connect(second);
        await ExpectFrame(first, "presence");
        await ExpectFrame(first, "presence");
        await ExpectFrame(second, "presence");

        await Task.WhenAll(
            Task.Run(() => BroadcastRange(0), _deadline.Token),
            Task.Run(() => BroadcastRange(24), _deadline.Token));

        var firstOrder = new List<int>();
        var secondOrder = new List<int>();
        for (var i = 0; i < 48; i++)
        {
            firstOrder.Add((await ExpectFrame(first, "test")).GetProperty("value").GetInt32());
            secondOrder.Add((await ExpectFrame(second, "test")).GetProperty("value").GetInt32());
        }
        Assert.Equal(Enumerable.Range(0, 48), firstOrder.Order());
        Assert.Equal(firstOrder, secondOrder);
        Assert.Equal(Enumerable.Range(0, 24), firstOrder.Where(i => i < 24));
        Assert.Equal(Enumerable.Range(24, 24), firstOrder.Where(i => i >= 24));

        await _hub.DisposeAsync();
        await Task.WhenAll(firstSession, secondSession).WaitAsync(_deadline.Token);

        void BroadcastRange(int start)
        {
            for (var value = start; value < start + 24; value++)
            {
                _hub.Broadcast(new { type = "test", value });
            }
        }
    }

    [Fact]
    public async Task SocketWithFullOutgoingQueue_IsDroppedWithoutWaitingForItsSend()
    {
        var socket = new TestSocket();
        var session = Connect(socket);
        await ExpectFrame(socket, "presence");

        var sending = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var sendCancelled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        socket.BeforeSend = async token =>
        {
            sending.TrySetResult();
            try
            {
                await Task.Delay(Timeout.InfiniteTimeSpan, token);
            }
            finally
            {
                if (token.IsCancellationRequested) sendCancelled.TrySetResult();
            }
        };

        _hub.Broadcast(new { type = "test" });
        await sending.Task.WaitAsync(_deadline.Token);
        for (var i = 0; i < 128; i++) _hub.Broadcast(new { type = "test" });
        await session.WaitAsync(TimeSpan.FromSeconds(5), _deadline.Token);

        Assert.True(sendCancelled.Task.IsCompleted);
        Assert.Empty(_hub.GetPresenceList());
    }

    [Fact]
    public async Task Rotate_NotifiesAndClosesTokenSockets_AndRejectsStaleRegistration()
    {
        var oldToken = _auth.Config.Token;
        var local = new TestSocket();
        var phone = new TestSocket();
        var localSession = Connect(local);
        var phoneSession = Connect(phone, oldToken);
        await ExpectFrame(local, "presence");
        await ExpectFrame(local, "presence");
        await ExpectFrame(phone, "presence");

        var lateSocket = new TestSocket();
        var (lateRequest, lateUpgrade) = SocketRequest(lateSocket, oldToken, pauseUpgrade: true);
        var lateSession = _endpoints.HandleRequestAsync(lateRequest);
        await lateUpgrade.Accepted.Task.WaitAsync(_deadline.Token);

        var rotation = Request("POST", "/api/auth/rotate");
        var releasePhoneSend = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        phone.BeforeSend = token => releasePhoneSend.Task.WaitAsync(token);
        await _endpoints.HandleRequestAsync(rotation);
        Assert.Equal(200, rotation.Response.StatusCode);
        // The phone's socket is still closing here, but its code is already refused.
        Assert.DoesNotContain(_hub.GetPresenceList(), device => device.Id == "phone");
        _hub.Broadcast(new { type = "test" });
        releasePhoneSend.SetResult();
        lateUpgrade.Release.TrySetResult();
        await lateSession.WaitAsync(_deadline.Token);
        Assert.Equal(WebSocketState.Aborted, lateSocket.State);

        Assert.Equal("rotated", (await ExpectFrame(phone, "auth")).GetProperty("action").GetString());
        Assert.Null(await phone.Frames.Reader.ReadAsync(_deadline.Token));
        await phoneSession.WaitAsync(_deadline.Token);
        Assert.Equal("rotated", (await ExpectFrame(local, "auth")).GetProperty("action").GetString());
        await ExpectFrame(local, "presence");
        Assert.Equal("test", (await ExpectFrame(local, "test")).GetProperty("type").GetString());

        var pairedAgain = new TestSocket();
        var newSession = Connect(pairedAgain, _auth.Config.Token);
        await ExpectFrame(pairedAgain, "presence");
        await _hub.DisposeAsync();
        await Task.WhenAll(localSession, newSession).WaitAsync(_deadline.Token);
    }

    private DefaultHttpContext Request(string method, string path)
    {
        var context = new DefaultHttpContext();
        context.Connection.RemoteIpAddress = IPAddress.Loopback;
        context.Request.Host = new HostString("localhost", 12345);
        context.Request.Method = method;
        context.Request.Path = path;
        context.RequestAborted = _deadline.Token;
        context.Response.Body = new MemoryStream();
        return context;
    }

    private static JsonElement ReadResponse(DefaultHttpContext context)
    {
        using var json = JsonDocument.Parse(((MemoryStream)context.Response.Body).ToArray());
        return json.RootElement.Clone();
    }

    private Task Connect(TestSocket socket, string? token = null)
    {
        var (request, _) = SocketRequest(socket, token);
        return _endpoints.HandleRequestAsync(request);
    }

    private (DefaultHttpContext Request, SocketUpgrade Upgrade) SocketRequest(TestSocket socket, string? token = null, bool pauseUpgrade = false)
    {
        var request = Request("GET", "/ws");
        if (token != null)
        {
            request.Connection.RemoteIpAddress = IPAddress.Parse("192.168.1.20");
            request.Request.QueryString = new QueryString($"?token={token}&senderId=phone");
        }
        var upgrade = new SocketUpgrade(socket, pauseUpgrade, _deadline.Token);
        request.Features.Set<IHttpWebSocketFeature>(upgrade);
        return (request, upgrade);
    }

    private async Task<JsonElement> ExpectFrame(TestSocket socket, string type)
    {
        var json = await socket.Frames.Reader.ReadAsync(_deadline.Token);
        Assert.NotNull(json);
        using var document = JsonDocument.Parse(json);
        Assert.Equal(type, document.RootElement.GetProperty("type").GetString());
        return document.RootElement.Clone();
    }

    private sealed class InterruptedUploadBody(CancellationTokenSource? abort, bool throws) : MemoryStream
    {
        public override async Task CopyToAsync(Stream destination, int bufferSize, CancellationToken cancellationToken)
        {
            await destination.WriteAsync(new byte[] { 1, 2, 3 }, cancellationToken);
            abort?.Cancel();
            if (!throws) return;
            cancellationToken.ThrowIfCancellationRequested();
            throw new IOException("Upload interrupted.");
        }
    }

    private sealed class FailedResponseBody : MemoryStream
    {
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default) =>
            ValueTask.FromException(new IOException("Response interrupted."));
    }

    private sealed class SocketUpgrade(TestSocket socket, bool pause, CancellationToken ct) : IHttpWebSocketFeature
    {
        public bool IsWebSocketRequest => true;
        public TaskCompletionSource Accepted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<WebSocket> AcceptAsync(WebSocketAcceptContext context)
        {
            Accepted.SetResult();
            if (pause) await Release.Task.WaitAsync(ct);
            return socket;
        }
    }

    private sealed class TestSocket : WebSocket
    {
        private readonly TaskCompletionSource<WebSocketReceiveResult> _receive = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private volatile WebSocketState _state = WebSocketState.Open;
        public Channel<string?> Frames { get; } = Channel.CreateUnbounded<string?>();
        public Func<CancellationToken, Task>? BeforeSend { get; set; }
        public override WebSocketCloseStatus? CloseStatus => null;
        public override string? CloseStatusDescription => null;
        public override WebSocketState State => _state;
        public override string? SubProtocol => null;

        public override void Abort()
        {
            _state = WebSocketState.Aborted;
            _receive.TrySetCanceled();
        }

        public override void Dispose() => Frames.Writer.TryComplete();

        public override Task CloseAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken) =>
            CloseOutputAsync(closeStatus, statusDescription, cancellationToken);

        public override Task CloseOutputAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
        {
            _state = WebSocketState.Closed;
            Frames.Writer.TryWrite(null);
            _receive.TrySetResult(new WebSocketReceiveResult(0, WebSocketMessageType.Close, true));
            return Task.CompletedTask;
        }

        public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken) =>
            _receive.Task.WaitAsync(cancellationToken);

        public override async Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken)
        {
            if (BeforeSend != null) await BeforeSend(cancellationToken);
            Frames.Writer.TryWrite(Encoding.UTF8.GetString(buffer));
        }
    }
}
