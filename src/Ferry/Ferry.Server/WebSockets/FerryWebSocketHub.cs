using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using Ferry.Server.Auth;

namespace Ferry.Server.WebSockets;

public sealed record PresenceDeviceDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name
);

public sealed class FerryWebSocketHub(FerryAuth auth) : IAsyncDisposable
{
    private const int QueueCapacity = 64;
    private static readonly TimeSpan SendTimeout = TimeSpan.FromSeconds(10);
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    private readonly record struct Frame(byte[] Bytes, bool CloseAfterSend = false);

    private sealed class Client(string id, string name, bool usesToken, CancellationToken ct)
    {
        public PresenceDeviceDto Device { get; } = new(id, name);
        public bool UsesToken { get; } = usesToken;
        public Channel<Frame> Outgoing { get; } = Channel.CreateBounded<Frame>(new BoundedChannelOptions(QueueCapacity)
        {
            SingleReader = true,
        });
        public CancellationTokenSource Stop { get; } = CancellationTokenSource.CreateLinkedTokenSource(ct);
        public TaskCompletionSource Finished { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task? StopTask { get; set; }
        public bool Closing { get; set; }
    }

    private readonly object _lock = new();
    private readonly object _rotationLock = new();
    private readonly List<Client> _clients = [];
    private bool _disposed;

    internal async Task HandleWebSocketAsync(
        WebSocket socket, string? senderId, string? senderName, AuthConfig? tokenConfig, CancellationToken ct)
    {
        var id = string.IsNullOrEmpty(senderId) ? "unknown" : senderId;
        var name = string.IsNullOrEmpty(senderName) ? "Device" : senderName;
        Client client;
        lock (_rotationLock)
        lock (_lock)
        {
            // Recheck the credential after the HTTP upgrade and under the rotation lock.
            if (_disposed || (tokenConfig != null && !ReferenceEquals(tokenConfig, auth.Config)))
            {
                socket.Abort();
                socket.Dispose();
                return;
            }

            client = new Client(id[..Math.Min(id.Length, 64)], name[..Math.Min(name.Length, 40)], tokenConfig != null, ct);
            _clients.Add(client);
            BroadcastPresence();
        }

        try
        {
            var receive = ReceiveAsync(socket, client);
            await Task.WhenAll(receive, SendAsync(socket, client, receive));
        }
        finally
        {
            Task stopTask;
            lock (_lock)
            {
                stopTask = StopClient(client);
            }

            try
            {
                await stopTask;
            }
            finally
            {
                socket.Dispose();
                client.Stop.Dispose();
                lock (_lock)
                {
                    _clients.Remove(client);
                    BroadcastPresence();
                    client.Finished.SetResult();
                }
            }
        }
    }

    private static async Task ReceiveAsync(WebSocket socket, Client client)
    {
        var buffer = new ArraySegment<byte>(new byte[4096]);
        try
        {
            while (socket.State is WebSocketState.Open or WebSocketState.CloseSent)
            {
                var result = await socket.ReceiveAsync(buffer, client.Stop.Token);
                if (result.MessageType == WebSocketMessageType.Close) break;
            }
        }
        catch
        {
            socket.Abort();
        }
        finally
        {
            client.Outgoing.Writer.TryComplete();
        }
    }

    private static async Task SendAsync(WebSocket socket, Client client, Task receive)
    {
        try
        {
            await foreach (var frame in client.Outgoing.Reader.ReadAllAsync(client.Stop.Token))
            {
                client.Stop.Token.ThrowIfCancellationRequested();
                if (socket.State != WebSocketState.Open) break;

                using var sendDeadline = CancellationTokenSource.CreateLinkedTokenSource(client.Stop.Token);
                sendDeadline.CancelAfter(SendTimeout);
                await socket.SendAsync(new ArraySegment<byte>(frame.Bytes), WebSocketMessageType.Text, true, sendDeadline.Token);
                if (frame.CloseAfterSend) break;
            }

            if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
            {
                using var closeDeadline = CancellationTokenSource.CreateLinkedTokenSource(client.Stop.Token);
                closeDeadline.CancelAfter(SendTimeout);
                await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "Closing", closeDeadline.Token);
                await receive.WaitAsync(closeDeadline.Token);
            }
        }
        catch
        {
            socket.Abort();
        }
    }

    public List<PresenceDeviceDto> GetPresenceList()
    {
        lock (_lock)
        {
            return _clients.Where(client => !client.Closing).Select(client => client.Device).DistinctBy(device => device.Id).ToList();
        }
    }

    private void BroadcastPresence()
    {
        Broadcast(new { type = "presence", presence = GetPresenceList() });
    }

    public void Broadcast<T>(T payload)
    {
        var frame = new Frame(JsonSerializer.SerializeToUtf8Bytes(payload, JsonOptions));
        lock (_lock)
        {
            if (_disposed) return;

            foreach (var client in _clients)
            {
                Enqueue(client, frame);
            }
        }
    }

    internal AuthConfig RotateToken()
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new { type = "auth", action = "rotated" }, JsonOptions);
        lock (_rotationLock)
        {
            var rotated = auth.RotateToken();
            lock (_lock)
            {
                foreach (var client in _clients)
                {
                    Enqueue(client, new Frame(bytes, CloseAfterSend: client.UsesToken));
                }
                // Devices with the old token are out now, not when their sockets finish closing.
                BroadcastPresence();
            }
            return rotated;
        }
    }

    private static void Enqueue(Client client, Frame frame)
    {
        if (client.Closing) return;

        if (!client.Outgoing.Writer.TryWrite(frame))
        {
            StopClient(client);
        }
        else if (frame.CloseAfterSend)
        {
            client.Closing = true;
            client.Outgoing.Writer.TryComplete();
        }
    }

    private static Task StopClient(Client client)
    {
        client.Closing = true;
        return client.StopTask ??= client.Stop.CancelAsync();
    }

    public async ValueTask DisposeAsync()
    {
        Task[] sessions;
        lock (_lock)
        {
            _disposed = true;
            foreach (var client in _clients)
            {
                StopClient(client);
            }
            sessions = _clients.Select(client => client.Finished.Task).ToArray();
        }

        await Task.WhenAll(sessions);
    }
}
