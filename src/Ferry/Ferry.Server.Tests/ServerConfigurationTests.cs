using System.Net;
using System.Net.Sockets;
using Ferry.Server;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting;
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
