using System.IO;
using System.Net.WebSockets;

namespace Ferry;

// One ReceiveAsync returns at most one buffer or one frame, not one message, so
// a long text has to be collected until EndOfMessage.
internal sealed class WebSocketMessageReader(WebSocket socket, int maxBytes)
{
    private readonly byte[] _chunk = new byte[64 * 1024];

    // Payload is null when the message went over maxBytes. The rest of it is
    // still read, so the next call starts on a message boundary.
    public async Task<(WebSocketMessageType Type, byte[]? Payload)> ReadAsync(CancellationToken ct)
    {
        using var message = new MemoryStream();
        var tooLong = false;
        while (true)
        {
            var result = await socket.ReceiveAsync(_chunk, ct);
            if (result.MessageType == WebSocketMessageType.Close) return (result.MessageType, null);

            tooLong |= message.Length + result.Count > maxBytes;
            if (!tooLong) message.Write(_chunk, 0, result.Count);
            if (result.EndOfMessage) return (result.MessageType, tooLong ? null : message.ToArray());
        }
    }
}
