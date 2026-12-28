namespace Ferry;

internal abstract record TransferItem(string Path);

// DeleteAfter marks a file Ferry made itself, such as a pasted screenshot.
internal sealed record UploadTransfer(string Path, bool DeleteAfter = false) : TransferItem(Path);

internal sealed record SaveTransfer(int MessageId, string Path) : TransferItem(Path);

internal enum TransferOutcome { Completed, Failed, Cancelled }

// The Upload queue: every upload and Save As goes through here, one at a time,
// because they share one progress row.
//
// Cancel stops the active transfer and the queue moves on to the next one. A
// failed transfer does not stop the queue either. It stays in Failed until it
// is retried, queued again, or discarded.
//
// Not thread-safe: use it from the UI thread only.
internal sealed class TransferQueue(
    Func<TransferItem, CancellationToken, Task> run,
    Action changed,
    Action<TransferItem, TransferOutcome> finished,
    CancellationToken lifetime)
{
    private sealed record Entry(TransferItem Item, TaskCompletionSource<TransferOutcome> Done);

    private readonly Queue<Entry> _waiting = new();
    private readonly List<TransferItem> _failed = [];
    private CancellationTokenSource? _active;
    private bool _running;

    public TransferItem? Current { get; private set; }
    public int Position { get; private set; }
    public int Total { get; private set; }
    public IReadOnlyList<TransferItem> Failed => _failed;

    // Completes when all of these items have finished, whatever the outcome.
    public Task<TransferOutcome[]> EnqueueAsync(IEnumerable<TransferItem> items)
    {
        var entries = items
            .Select(item => new Entry(item, new(TaskCreationOptions.RunContinuationsAsynchronously)))
            .ToList();
        foreach (var entry in entries)
        {
            _failed.Remove(entry.Item);
            _waiting.Enqueue(entry);
        }
        Total += entries.Count;

        if (!_running) _ = PumpAsync();
        else changed();
        return Task.WhenAll(entries.Select(entry => entry.Done.Task));
    }

    public Task RetryFailedAsync() => EnqueueAsync(_failed.ToList());

    public void CancelCurrent() => _active?.Cancel();

    public void DiscardFailed()
    {
        var discarded = _failed.ToList();
        _failed.Clear();
        foreach (var item in discarded) finished(item, TransferOutcome.Cancelled);
        changed();
    }

    private async Task PumpAsync()
    {
        _running = true;
        while (_waiting.TryDequeue(out var entry))
        {
            Position++;
            Current = entry.Item;
            var outcome = lifetime.IsCancellationRequested
                ? TransferOutcome.Cancelled
                : await RunOneAsync(entry.Item);
            Current = null;
            if (outcome == TransferOutcome.Failed) _failed.Add(entry.Item);
            finished(entry.Item, outcome);
            entry.Done.SetResult(outcome);
        }
        Position = Total = 0;
        _running = false;
        changed();
    }

    private async Task<TransferOutcome> RunOneAsync(TransferItem item)
    {
        using var active = CancellationTokenSource.CreateLinkedTokenSource(lifetime);
        _active = active;
        changed();
        try
        {
            await run(item, active.Token);
            return TransferOutcome.Completed;
        }
        catch (Exception ex)
        {
            if (active.IsCancellationRequested) return TransferOutcome.Cancelled;
            App.Log($"transfer failed: {ex.Message}");
            return TransferOutcome.Failed;
        }
        finally { _active = null; }
    }
}
