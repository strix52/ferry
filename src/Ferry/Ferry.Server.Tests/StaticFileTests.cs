using System.Net;
using System.Text;
using Ferry.Server.Auth;
using Ferry.Server.Data;
using Ferry.Server.Endpoints;
using Ferry.Server.WebSockets;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Xunit;

namespace Ferry.Server.Tests;

public sealed class StaticFileTests : IAsyncLifetime
{
    private readonly string _tempDir = Path.Combine(Path.GetTempPath(), "ferry-static-test-" + Guid.NewGuid().ToString("N"));
    private readonly CancellationTokenSource _deadline = new(TimeSpan.FromSeconds(20));
    private string _publicDir = null!;
    private FerryDatabase _db = null!;
    private FerryWebSocketHub _hub = null!;
    private FerryEndpoints _endpoints = null!;

    public Task InitializeAsync()
    {
        _publicDir = Path.Combine(_tempDir, "public");
        Directory.CreateDirectory(_publicDir);
        var dataDir = Path.Combine(_tempDir, "data");
        _db = new FerryDatabase(dataDir);
        var auth = new FerryAuth(dataDir);
        _hub = new FerryWebSocketHub(auth);
        _endpoints = new FerryEndpoints(_db, auth, _hub, new FerryServerConfig { Port = 12345, PublicDir = _publicDir });
        return Task.CompletedTask;
    }

    public async Task DisposeAsync()
    {
        await _hub.DisposeAsync();
        _db.Dispose();
        using var pool = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = Path.Combine(_tempDir, "data", "flow.db"),
            Mode = SqliteOpenMode.ReadWriteCreate,
        }.ConnectionString);
        SqliteConnection.ClearPool(pool);
        _deadline.Dispose();
        Directory.Delete(_tempDir, recursive: true);
    }

    [Theory]
    [InlineData("mark.png", "image/png")]
    [InlineData("favicon.ico", "image/x-icon")]
    [InlineData("font.ttf", "font/ttf")]
    [InlineData("site.webmanifest", "application/manifest+json")]
    [InlineData("robots.txt", "text/plain; charset=utf-8")]
    public async Task StaticFile_NewTypes_GetExpectedContentType(string name, string expected)
    {
        var bytes = Encoding.UTF8.GetBytes("synthetic content");
        await File.WriteAllBytesAsync(Path.Combine(_publicDir, name), bytes, _deadline.Token);
        var context = Request("GET", "/" + name);

        await _endpoints.HandleRequestAsync(context);

        Assert.Equal(200, context.Response.StatusCode);
        Assert.Equal(expected, context.Response.ContentType);
        Assert.Equal(bytes, Body(context));
    }

    [Fact]
    public async Task StaticFile_SendsNoCacheAndETag()
    {
        await File.WriteAllTextAsync(Path.Combine(_publicDir, "index.html"), "<h1>hello</h1>", _deadline.Token);
        var context = Request("GET", "/");

        await _endpoints.HandleRequestAsync(context);

        Assert.Equal(200, context.Response.StatusCode);
        Assert.Equal("no-cache", context.Response.Headers.CacheControl.ToString());
        Assert.False(string.IsNullOrEmpty(context.Response.Headers.ETag.ToString()));
    }

    [Fact]
    public async Task StaticFile_SameETag_Returns304WithoutBody()
    {
        await File.WriteAllTextAsync(Path.Combine(_publicDir, "index.html"), "hello", _deadline.Token);
        var first = Request("GET", "/index.html");
        await _endpoints.HandleRequestAsync(first);
        var etag = first.Response.Headers.ETag.ToString();
        Assert.False(string.IsNullOrEmpty(etag));

        var second = Request("GET", "/index.html");
        second.Request.Headers.IfNoneMatch = etag;
        await _endpoints.HandleRequestAsync(second);

        Assert.Equal(304, second.Response.StatusCode);
        Assert.Equal(etag, second.Response.Headers.ETag.ToString());
        Assert.Equal("no-cache", second.Response.Headers.CacheControl.ToString());
        Assert.Empty(Body(second));
    }

    [Fact]
    public async Task StaticFile_ChangedFile_Returns200WithNewETag()
    {
        var path = Path.Combine(_publicDir, "index.html");
        await File.WriteAllTextAsync(path, "first", _deadline.Token);
        var first = Request("GET", "/index.html");
        await _endpoints.HandleRequestAsync(first);
        var oldETag = first.Response.Headers.ETag.ToString();

        await File.WriteAllTextAsync(path, "second version", _deadline.Token);
        var second = Request("GET", "/index.html");
        second.Request.Headers.IfNoneMatch = oldETag;
        await _endpoints.HandleRequestAsync(second);

        Assert.Equal(200, second.Response.StatusCode);
        Assert.NotEqual(oldETag, second.Response.Headers.ETag.ToString());
        Assert.Equal(Encoding.UTF8.GetBytes("second version"), Body(second));
    }

    [Theory]
    [InlineData("/../outside.txt")]
    [InlineData("/%2e%2e/outside.txt")]
    public async Task StaticFile_DotDotPath_IsRefused(string path)
    {
        await File.WriteAllTextAsync(Path.Combine(_tempDir, "outside.txt"), "secret", _deadline.Token);
        var context = Request("GET", path);

        await _endpoints.HandleRequestAsync(context);

        Assert.Equal(403, context.Response.StatusCode);
        Assert.DoesNotContain("secret", Encoding.UTF8.GetString(Body(context)));
    }

    [Fact]
    public async Task ApiResponse_HasNoStaticCacheHeaders()
    {
        var context = Request("GET", "/api/info");

        await _endpoints.HandleRequestAsync(context);

        Assert.Equal(200, context.Response.StatusCode);
        Assert.False(context.Response.Headers.ContainsKey("Cache-Control"));
        Assert.False(context.Response.Headers.ContainsKey("ETag"));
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

    private static byte[] Body(DefaultHttpContext context) => ((MemoryStream)context.Response.Body).ToArray();
}
