using System.IO;

namespace Ferry;

// The words for the transfer row and for the clipboard hotkey's result.
internal static class TransferText
{
    public static string Active(TransferItem item) =>
        item is SaveTransfer ? $"Saving {Name(item)}…" : $"Uploading {Name(item)}…";

    // Null for a lone Save As, which never had a queue line.
    public static string? Queue(TransferItem item, int position, int total) =>
        total > 1 ? $"{position} of {total} · {total - position} queued"
        : item is SaveTransfer ? null
        : "1 transfer";

    public static string Failed(IReadOnlyList<TransferItem> failed)
    {
        var saves = failed.Count(item => item is SaveTransfer);
        var verb = saves == failed.Count ? "save" : saves == 0 ? "send" : "transfer";
        var what = failed.Count == 1 ? Name(failed[0]) : $"{failed.Count} files";
        return $"Couldn't {verb} {what} · Retry available";
    }

    public static (string Title, string Text) ClipboardResult(IReadOnlyList<TransferOutcome> outcomes)
    {
        if (outcomes.Count == 0) return ("Nothing to send", "There is no text or file on the clipboard.");

        var sent = outcomes.Count(outcome => outcome == TransferOutcome.Completed);
        var failed = outcomes.Count(outcome => outcome == TransferOutcome.Failed);
        if (sent == outcomes.Count)
            return ("Sent to Ferry", sent == 1 ? "The clipboard's file was sent." : $"{sent} files were sent.");
        if (sent == 0 && failed == 0) return ("Send cancelled", "The clipboard's files were not sent.");

        var retry = failed > 0 ? " Open Ferry to retry." : "";
        return sent == 0
            ? ("Send failed", "The clipboard's files were not sent." + retry)
            : ("Partly sent", $"{sent} of {outcomes.Count} files were sent." + retry);
    }

    private static string Name(TransferItem item) => Path.GetFileName(item.Path);
}
