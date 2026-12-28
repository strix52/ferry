using System.Net;
using System.Net.Sockets;
using Ferry.Server.Auth;
using Ferry.Server.Data;
using Ferry.Server.Endpoints;
using Ferry.Server.WebSockets;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets;
using Microsoft.AspNetCore.WebSockets;
using Microsoft.Extensions.Logging;

namespace Ferry.Server;

public sealed class FerryServerConfig
{
    public int Port { get; init; } = 8787;
    public bool ListenOnLan { get; init; }
    public string DataDir { get; init; } = "";
    public string PublicDir { get; init; } = "";
}

public sealed class FerryServerInstance : IAsyncDisposable
{
    internal const long JsonRequestBodyLimit = 1_000_000;
    internal const long UploadRequestBodyLimit = 1024L * 1024L * 1024L;

    private readonly WebApplication _app;
    private readonly FerryDatabase _db;
    private readonly FerryAuth _auth;
    private readonly FerryWebSocketHub _hub;

    public int Port { get; }
    public FerryDatabase Database => _db;
    public FerryAuth Auth => _auth;
    public FerryWebSocketHub Hub => _hub;

    public FerryServerInstance(WebApplication app, FerryDatabase db, FerryAuth auth, FerryWebSocketHub hub, int port)
    {
        _app = app;
        _db = db;
        _auth = auth;
        _hub = hub;
        Port = port;
    }

    public static async Task<FerryServerInstance> StartAsync(FerryServerConfig config, CancellationToken ct = default)
    {
        var builder = WebApplication.CreateBuilder();

        builder.WebHost.ConfigureKestrel(options => ConfigureKestrel(options, config));
        if (OperatingSystem.IsWindows())
            builder.WebHost.UseSockets(options => options.CreateBoundListenSocket = CreateBoundListenSocket);

        builder.Logging.ClearProviders();

        var db = new FerryDatabase(config.DataDir);
        var auth = new FerryAuth(config.DataDir);
        var hub = new FerryWebSocketHub(auth);
        var endpoints = new FerryEndpoints(db, auth, hub, config);

        var app = builder.Build();

        app.UseWebSockets(CreateWebSocketOptions());

        app.Run(endpoints.HandleRequestAsync);

        var server = new FerryServerInstance(app, db, auth, hub, config.Port);
        try
        {
            await app.StartAsync(ct);
            return server;
        }
        catch
        {
            await server.DisposeAsync();
            throw;
        }
    }

    internal static Socket CreateBoundListenSocket(EndPoint endpoint)
    {
        if (endpoint is not IPEndPoint ipEndpoint)
            return SocketTransportOptions.CreateDefaultBoundListenSocket(endpoint);

        var socket = new Socket(ipEndpoint.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
        try
        {
            socket.ExclusiveAddressUse = true;
            if (ipEndpoint.Address.Equals(IPAddress.IPv6Any))
                socket.DualMode = true;
            socket.Bind(endpoint);
            return socket;
        }
        catch (SocketException ex) when (ex.SocketErrorCode == SocketError.AccessDenied)
        {
            socket.Dispose();
            // Kestrel treats other socket errors as an unavailable address family.
            throw new AddressInUseException($"Failed to bind to {endpoint}.", ex);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    internal static void ConfigureKestrel(KestrelServerOptions options, FerryServerConfig config)
    {
        if (config.ListenOnLan)
            options.ListenAnyIP(config.Port);
        else
            options.ListenLocalhost(config.Port);

        options.Limits.MaxRequestBodySize = JsonRequestBodyLimit;
    }

    internal static WebSocketOptions CreateWebSocketOptions() => new()
    {
        KeepAliveInterval = TimeSpan.FromSeconds(25),
        KeepAliveTimeout = TimeSpan.FromSeconds(60),
    };

    public async Task StopAsync(CancellationToken ct = default)
    {
        await _hub.DisposeAsync();
        await _app.StopAsync(ct);
    }

    public async ValueTask DisposeAsync()
    {
        await _hub.DisposeAsync();
        await _app.DisposeAsync();
        _db.Dispose();
    }
}
