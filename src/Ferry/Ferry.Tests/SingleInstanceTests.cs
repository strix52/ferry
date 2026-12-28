using System;
using System.Threading;
using System.Threading.Tasks;
using Ferry;
using Xunit;

namespace Ferry.Tests;

public sealed class SingleInstanceTests
{
    private static readonly TimeSpan Wait = TimeSpan.FromSeconds(10);
    private readonly string _name = "Ferry.Tests." + Guid.NewGuid().ToString("N");

    // The mutex belongs to a thread, so every "process" here is its own thread.
    private static T OnNewThread<T>(Func<T> action)
    {
        T result = default!;
        WpfTestHarness.InvokeFromWorker(() => result = action());
        return result;
    }

    private bool SecondLaunchStarts(bool showWindow, TimeSpan ownerWait) => OnNewThread(() =>
    {
        using var second = SingleInstance.Acquire(_name, showWindow, ownerWait);
        return second is not null;
    });

    [Fact]
    public void SecondLaunch_WithShowWindow_SignalsTheOwnerEachTime()
    {
        using var owner = SingleInstance.Acquire(_name, showWindow: false, Wait);
        Assert.NotNull(owner);
        using var shown = new SemaphoreSlim(0);
        owner.OnShowRequested(() => shown.Release());

        for (var launch = 0; launch < 2; launch++)
        {
            Assert.False(SecondLaunchStarts(showWindow: true, Wait));
            Assert.True(shown.Wait(Wait));
        }
    }

    [Fact]
    public void SecondLaunch_WithoutShowWindow_ExitsWithoutSignalling()
    {
        using var owner = SingleInstance.Acquire(_name, showWindow: true, Wait);
        using var shown = new SemaphoreSlim(0);
        owner!.OnShowRequested(() => shown.Release());

        Assert.False(SecondLaunchStarts(showWindow: false, Wait));
        Assert.False(shown.Wait(TimeSpan.FromMilliseconds(200)));
    }

    [Fact]
    public void SignalSentWhileTheOwnerIsStarting_IsDeliveredLater()
    {
        using var owner = SingleInstance.Acquire(_name, showWindow: false, Wait);
        Assert.False(SecondLaunchStarts(showWindow: true, Wait));

        using var shown = new SemaphoreSlim(0);
        owner!.OnShowRequested(() => shown.Release());
        Assert.True(shown.Wait(Wait));
    }

    [Fact]
    public async Task LaunchDuringShutdown_TakesOverOnceTheOwnerIsGone()
    {
        using var stopping = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var owner = new Thread(() =>
        {
            using var first = SingleInstance.Acquire(_name, showWindow: false, Wait);
            first!.StopListening();
            stopping.Set();
            release.Wait(Wait);
        });
        owner.Start();
        Assert.True(stopping.Wait(Wait));

        Assert.False(SecondLaunchStarts(showWindow: true, TimeSpan.FromMilliseconds(100)));
        var next = Task.Run(() => SecondLaunchStarts(showWindow: true, Wait));
        release.Set();
        Assert.True(await next);
        owner.Join();
    }

    [Fact]
    public void AbandonedMutex_IsTakenOver()
    {
        // Another open handle keeps the kernel object alive after its owner dies.
        SingleInstance? crashed = null;
        var thread = new Thread(() => crashed = SingleInstance.Acquire(_name, showWindow: false, Wait));
        thread.Start();
        thread.Join();
        Assert.NotNull(crashed);

        Assert.True(SecondLaunchStarts(showWindow: false, Wait));
        GC.KeepAlive(crashed);
    }

    [Fact]
    public void Dispose_FreesTheNameAndOtherNamesAreIndependent()
    {
        using (SingleInstance.Acquire(_name, showWindow: false, Wait))
        {
            Assert.True(OnNewThread(() =>
            {
                using var otherPort = SingleInstance.Acquire(_name + "1", showWindow: false, Wait);
                return otherPort is not null;
            }));
        }
        Assert.True(SecondLaunchStarts(showWindow: false, Wait));
    }
}
