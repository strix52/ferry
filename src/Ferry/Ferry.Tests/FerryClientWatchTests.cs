using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Ferry;
using Xunit;

namespace Ferry.Tests;

public sealed class FerryClientWatchTests
{
    private static byte[] MessageJson(int id, string text) => JsonSerializer.SerializeToUtf8Bytes(new
    {
        type = "message",
        message = new { id, kind = "text", senderId = "phone", senderName = "Phone", text, deleted = false, createdAt = 1L },
    });

    // Sends each payload as one message, in frames of frameSize bytes.
    private static async Task<(List<FerryMessage> Received, int Changes)> WatchAsync(
        int frameSize, params byte[][] payloads)
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();

        using var listener = new HttpListener();
        listener.Prefixes.Add($"http://localhost:{port}/");
        listener.Start();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));

        var server = Task.Run(async () =>
        {
            var context = await listener.GetContextAsync();
            var socket = (await context.AcceptWebSocketAsync(null)).WebSocket;
            foreach (var payload in payloads)
            {
                for (var at = 0; at < payload.Length; at += frameSize)
                {
                    var count = Math.Min(frameSize, payload.Length - at);
                    await socket.SendAsync(payload.AsMemory(at, count), WebSocketMessageType.Text,
                        at + count == payload.Length, timeout.Token);
                }
            }
            await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, timeout.Token);
        });

        var received = new List<FerryMessage>();
        var changes = 0;
        using var client = new FerryClient(baseAddress: $"http://localhost:{port}");
        await client.WatchAsync(
            () => { changes++; return Task.CompletedTask; },
            timeout.Token,
            onMessage: message => { received.Add(message); return Task.CompletedTask; });
        await server;
        return (received, changes);
    }

    [Fact]
    public async Task MessageLongerThanTheReceiveBuffer_IsDelivered()
    {
        var text = new string('x', 900_000);
        var (received, changes) = await WatchAsync(int.MaxValue, MessageJson(1, text), MessageJson(2, "next"));

        Assert.Equal(2, changes);
        Assert.Equal(text, received[0].Text);
        Assert.Equal("next", received[1].Text);
    }

    [Fact]
    public async Task FramesThatSplitACharacter_AreJoinedBeforeDecoding()
    {
        var payload = Encoding.UTF8.GetBytes(
            """{"type":"message","message":{"id":1,"kind":"text","senderId":"p","senderName":"P","text":"नमस्ते 🚢","createdAt":1}}""");
        var (received, _) = await WatchAsync(3, payload);

        Assert.Equal("नमस्ते 🚢", Assert.Single(received).Text);
    }

    [Fact]
    public async Task MessageOverTheLimit_StillRefreshesAndDoesNotBreakTheNextOne()
    {
        var (received, changes) = await WatchAsync(
            int.MaxValue, new byte[FerryClient.MaxSocketMessageBytes + 1], MessageJson(2, "next"));

        Assert.Equal(2, changes);
        Assert.Equal("next", Assert.Single(received).Text);
    }
}
