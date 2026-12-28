using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Ferry;
using Xunit;

namespace Ferry.Tests;

public sealed class TransferQueueTests
{
    // Each started transfer waits until the test completes it.
    private sealed class Rig : IDisposable
    {
        public readonly List<(string Path, TaskCompletionSource Done)> Started = [];
        public readonly List<(string Path, TransferOutcome Outcome)> Finished = [];
        public readonly CancellationTokenSource Lifetime = new();
        public readonly TransferQueue Queue;
        public int Changes;

        public Rig() => Queue = new TransferQueue(
            (item, ct) =>
            {
                var done = new TaskCompletionSource();
                ct.Register(() => done.TrySetCanceled(ct));
                Started.Add((item.Path, done));
                return done.Task;
            },
            () => Changes++,
            (item, outcome) => Finished.Add((item.Path, outcome)),
            Lifetime.Token);

        public Task<TransferOutcome[]> Add(params string[] paths) =>
            Queue.EnqueueAsync(paths.Select(path => new UploadTransfer(path)));

        public void Succeed() { Started[^1].Done.TrySetResult(); WpfTestHarness.PumpDispatcher(); }
        public void Fail() { Started[^1].Done.TrySetException(new IOException("offline")); WpfTestHarness.PumpDispatcher(); }
        public void Cancel() { Queue.CancelCurrent(); WpfTestHarness.PumpDispatcher(); }
        public string[] StartedPaths => Started.Select(s => s.Path).ToArray();
        public string[] FailedPaths => Queue.Failed.Select(f => f.Path).ToArray();
        public void Dispose() => Lifetime.Dispose();
    }

    private static void Run(Action<Rig> test) => WpfTestHarness.RunInSta(() =>
    {
        using var rig = new Rig();
        test(rig);
    });

    [Fact]
    public void SeparateBatches_RunOneAtATimeInOrder() => Run(rig =>
    {
        rig.Add("a", "b");
        rig.Add("c");
        Assert.Equal(["a"], rig.StartedPaths);
        Assert.Equal((1, 3), (rig.Queue.Position, rig.Queue.Total));

        rig.Succeed();
        Assert.Equal(["a", "b"], rig.StartedPaths);
        rig.Succeed();
        rig.Succeed();
        Assert.Equal(["a", "b", "c"], rig.StartedPaths);
        Assert.Null(rig.Queue.Current);
        Assert.Equal(0, rig.Queue.Total);
    });

    [Fact]
    public void Cancel_StopsOnlyTheActiveTransfer() => Run(rig =>
    {
        var batch = rig.Add("a", "b");
        rig.Cancel();
        Assert.Equal("b", rig.Queue.Current!.Path);
        rig.Succeed();

        Assert.Equal([TransferOutcome.Cancelled, TransferOutcome.Completed], batch.Result);
        Assert.Empty(rig.Queue.Failed);
    });

    [Fact]
    public void EveryFailure_StaysRetryable() => Run(rig =>
    {
        var batch = rig.Add("a", "b", "c");
        rig.Fail();
        rig.Succeed();
        rig.Fail();
        Assert.Equal([TransferOutcome.Failed, TransferOutcome.Completed, TransferOutcome.Failed], batch.Result);
        Assert.Equal(["a", "c"], rig.FailedPaths);

        // A later, unrelated upload does not lose them.
        rig.Add("d");
        rig.Succeed();
        Assert.Equal(["a", "c"], rig.FailedPaths);

        rig.Queue.RetryFailedAsync();
        rig.Succeed();
        rig.Fail();
        Assert.Equal(["c"], rig.FailedPaths);
    });

    [Fact]
    public void Discard_DropsFailuresAndReportsThem() => Run(rig =>
    {
        rig.Add("a");
        rig.Fail();
        rig.Queue.DiscardFailed();

        Assert.Empty(rig.Queue.Failed);
        Assert.Equal([("a", TransferOutcome.Failed), ("a", TransferOutcome.Cancelled)], rig.Finished);
    });

    [Fact]
    public void Closing_CancelsEverythingWithoutStartingMore() => Run(rig =>
    {
        var batch = rig.Add("a", "b");
        rig.Lifetime.Cancel();
        WpfTestHarness.PumpDispatcher();

        Assert.Equal(["a"], rig.StartedPaths);
        Assert.Equal([TransferOutcome.Cancelled, TransferOutcome.Cancelled], batch.Result);
    });

    [Fact]
    public void RowText_DescribesUploadsSavesAndFailures()
    {
        var upload = new UploadTransfer(@"C:\x\a.txt");
        var save = new SaveTransfer(1, @"C:\x\b.txt");

        Assert.Equal("Uploading a.txt…", TransferText.Active(upload));
        Assert.Equal("Saving b.txt…", TransferText.Active(save));
        Assert.Equal("1 transfer", TransferText.Queue(upload, 1, 1));
        Assert.Null(TransferText.Queue(save, 1, 1));
        Assert.Equal("2 of 3 · 1 queued", TransferText.Queue(save, 2, 3));
        Assert.Equal("Couldn't send a.txt · Retry available", TransferText.Failed([upload]));
        Assert.Equal("Couldn't save b.txt · Retry available", TransferText.Failed([save]));
        Assert.Equal("Couldn't transfer 2 files · Retry available", TransferText.Failed([upload, save]));
    }

    [Theory]
    [InlineData("Nothing to send")]
    [InlineData("Sent to Ferry", TransferOutcome.Completed, TransferOutcome.Completed)]
    [InlineData("Send failed", TransferOutcome.Failed)]
    [InlineData("Partly sent", TransferOutcome.Completed, TransferOutcome.Failed)]
    [InlineData("Send cancelled", TransferOutcome.Cancelled)]
    public void ClipboardResult_ReportsWhatHappened(string title, params object[] outcomes)
    {
        Assert.Equal(title, TransferText.ClipboardResult(outcomes.Cast<TransferOutcome>().ToArray()).Title);
    }
}
