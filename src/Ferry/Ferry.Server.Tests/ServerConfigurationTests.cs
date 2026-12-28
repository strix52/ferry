using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using Ferry.Server;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Xunit;

namespace Ferry.Server.Tests;

public sealed class ServerConfigurationTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DefaultConfiguration_BindsOnlyAvailableLoopbackAddresses(bool ipv6Available)
    {
        var config = new FerryServerConfig();
        var transport = new RecordingTransport(ipv6Available);
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.ConfigureKestrel(options => FerryServerInstance.ConfigureKestrel(options, config));
        builder.Services.RemoveAll<IConnectionListenerFactory>();
        builder.Services.AddSingleton<IConnectionListenerFactory>(transport);
        await using var app = builder.Build();

        await app.StartAsync();

        Assert.Equal(
            [new IPEndPoint(IPAddress.Loopback, config.Port), new IPEndPoint(IPAddress.IPv6Loopback, config.Port)],
            transport.Attempted);
        var expected = ipv6Available
            ? new[] { IPAddress.Loopback, IPAddress.IPv6Loopback }
            : new[] { IPAddress.Loopback };
        Assert.Equal(expected, transport.Bound.Select(endpoint => endpoint.Address));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task LanConfiguration_AsksForAllAddresses(bool ipv6Available)
    {
        var config = new FerryServerConfig { ListenOnLan = true };
        var transport = new RecordingTransport(ipv6Available);
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.ConfigureKestrel(options => FerryServerInstance.ConfigureKestrel(options, config));
        builder.Services.RemoveAll<IConnectionListenerFactory>();
        builder.Services.AddSingleton<IConnectionListenerFactory>(transport);
        await using var app = builder.Build();

        await app.StartAsync();

        var ipv6 = new IPEndPoint(IPAddress.IPv6Any, config.Port);
        var ipv4 = new IPEndPoint(IPAddress.Any, config.Port);
        Assert.Equal(ipv6Available ? [ipv6] : new[] { ipv6, ipv4 }, transport.Attempted);
        Assert.Equal(ipv6Available ? ipv6 : ipv4, Assert.Single(transport.Bound));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LoopbackServer_RejectsOverlappingWildcardBind(bool dualStack)
    {
        if (!OperatingSystem.IsWindows() || (dualStack && !Socket.OSSupportsIPv6)) return;

        await WithTemporaryServerConfig(async config =>
        {
            await using var server = await FerryServerInstance.StartAsync(config);
            var error = Record.Exception(() =>
            {
                var address = dualStack ? IPAddress.IPv6Any : IPAddress.Any;
                using var wildcard = FerryServerInstance.CreateBoundListenSocket(new IPEndPoint(address, config.Port));
            });
            Assert.True(error is AddressInUseException or SocketException { SocketErrorCode: SocketError.AddressAlreadyInUse },
                $"Expected an address-in-use failure, got {error}.");
        });
    }

    [Fact]
    public void WindowsWildcardBind_UsesExclusiveDualStackSocket()
    {
        if (!OperatingSystem.IsWindows() || !Socket.OSSupportsIPv6) return;

        using var wildcard = FerryServerInstance.CreateBoundListenSocket(new IPEndPoint(IPAddress.IPv6Any, 0));
        Assert.True(wildcard.ExclusiveAddressUse);
        Assert.True(wildcard.DualMode);
        var port = Assert.IsType<IPEndPoint>(wildcard.LocalEndPoint).Port;
        using var loopback = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        Assert.Throws<SocketException>(() => loopback.Bind(new IPEndPoint(IPAddress.Loopback, port)));
    }

    [Fact]
    public async Task LoopbackStartup_FailsWhenOnlyIpv6PortIsReserved()
    {
        if (!Socket.OSSupportsIPv6) return;

        using var wildcard = new Socket(AddressFamily.InterNetworkV6, SocketType.Stream, ProtocolType.Tcp);
        wildcard.ExclusiveAddressUse = true;
        wildcard.Bind(new IPEndPoint(IPAddress.IPv6Any, 0));
        var port = Assert.IsType<IPEndPoint>(wildcard.LocalEndPoint).Port;

        await WithTemporaryServerConfig(async config =>
        {
            var error = await Assert.ThrowsAsync<IOException>(async () =>
            {
                await using var server = await FerryServerInstance.StartAsync(config);
            });
            Assert.IsType<AddressInUseException>(error.InnerException);
            using var ipv4 = FerryServerInstance.CreateBoundListenSocket(new IPEndPoint(IPAddress.Loopback, port));
        }, port);
    }

    [Fact]
    public async Task LoopbackServer_RestartsImmediatelyWithConnectedClients()
    {
        await WithTemporaryServerConfig(async config =>
        {
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            using var http = new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{config.Port}") };
            using var ws = new ClientWebSocket();
            await using (var first = await FerryServerInstance.StartAsync(config, deadline.Token))
            {
                await http.GetStringAsync("/api/info", deadline.Token);
                await ws.ConnectAsync(new Uri($"ws://127.0.0.1:{config.Port}/ws"), deadline.Token);
                await first.StopAsync(deadline.Token);
            }

            await using var second = await FerryServerInstance.StartAsync(config, deadline.Token);
            await http.GetStringAsync("/api/info", deadline.Token);
            await second.StopAsync(deadline.Token);
        });
    }

    private static async Task WithTemporaryServerConfig(Func<FerryServerConfig, Task> test, int? reservedPort = null)
    {
        if (reservedPort is null)
        {
            using var probe = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
            probe.Bind(new IPEndPoint(IPAddress.Loopback, 0));
            reservedPort = Assert.IsType<IPEndPoint>(probe.LocalEndPoint).Port;
        }

        var directory = Directory.CreateTempSubdirectory("ferry-server-config-");
        try
        {
            await test(new FerryServerConfig { DataDir = directory.FullName, Port = reservedPort.Value });
        }
        finally
        {
            using var pool = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = Path.Combine(directory.FullName, "flow.db"),
                Mode = SqliteOpenMode.ReadWriteCreate,
            }.ConnectionString);
            SqliteConnection.ClearPool(pool);
            directory.Delete(recursive: true);
        }
    }

    [Fact]
    public void RequestBodyLimits_PreserveJsonAndUploadContract()
    {
        Assert.Equal(1_000_000, FerryServerInstance.JsonRequestBodyLimit);
        Assert.Equal(1024L * 1024L * 1024L, FerryServerInstance.UploadRequestBodyLimit);
    }

    [Fact]
    public void WebSocketHeartbeat_UsesProtocolPingAndSixtySecondTimeout()
    {
        var options = FerryServerInstance.CreateWebSocketOptions();

        Assert.Equal(TimeSpan.FromSeconds(25), options.KeepAliveInterval);
        Assert.Equal(TimeSpan.FromSeconds(60), options.KeepAliveTimeout);
    }

    private sealed class RecordingTransport(bool ipv6Available) : IConnectionListenerFactory
    {
        public List<IPEndPoint> Attempted { get; } = [];
        public List<IPEndPoint> Bound { get; } = [];

        public ValueTask<IConnectionListener> BindAsync(EndPoint endpoint, CancellationToken cancellationToken = default)
        {
            var ipEndpoint = Assert.IsType<IPEndPoint>(endpoint);
            Attempted.Add(ipEndpoint);
            if (!ipv6Available && ipEndpoint.AddressFamily == AddressFamily.InterNetworkV6)
                throw new SocketException((int)SocketError.AddressFamilyNotSupported);

            Bound.Add(ipEndpoint);
            return ValueTask.FromResult<IConnectionListener>(new IdleListener(endpoint));
        }
    }

    private sealed class IdleListener(EndPoint endpoint) : IConnectionListener
    {
        public EndPoint EndPoint { get; } = endpoint;
        public ValueTask<ConnectionContext?> AcceptAsync(CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<ConnectionContext?>(null);
        public ValueTask UnbindAsync(CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}
