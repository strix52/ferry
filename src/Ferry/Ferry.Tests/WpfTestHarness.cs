using System;
using System.Runtime.ExceptionServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Threading;

namespace Ferry.Tests;

internal static class WpfTestHarness
{
    public static void RunInSta(Action action)
    {
        Exception? error = null;
        var thread = new Thread(() =>
        {
            try
            {
                var ctx = new DispatcherSynchronizationContext(Dispatcher.CurrentDispatcher);
                SynchronizationContext.SetSynchronizationContext(ctx);
                action();
            }
            catch (Exception ex)
            {
                error = ex;
            }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.IsBackground = true;
        thread.Start();
        thread.Join();

        if (error != null)
        {
            ExceptionDispatchInfo.Capture(error).Throw();
        }
    }

    public static void RunInStaAsync(Func<Task> action, int timeoutMs = 30_000)
    {
        Exception? error = null;
        var thread = new Thread(() =>
        {
            var dispatcher = Dispatcher.CurrentDispatcher;
            SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(dispatcher));
            var frame = new DispatcherFrame();

            async void Run()
            {
                try
                {
                    await action();
                }
                catch (Exception ex)
                {
                    error = ex;
                }
                finally
                {
                    frame.Continue = false;
                }
            }

            dispatcher.BeginInvoke(Run);
            Dispatcher.PushFrame(frame);
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.IsBackground = true;
        thread.Start();
        if (!thread.Join(timeoutMs))
        {
            throw new TimeoutException($"STA async test did not complete within {timeoutMs} ms.");
        }
        if (error != null)
        {
            ExceptionDispatchInfo.Capture(error).Throw();
        }
    }

    public static void PumpDispatcher()
    {
        var dispatcher = Dispatcher.CurrentDispatcher;
        var frame = new DispatcherFrame();
        dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle, () => { frame.Continue = false; });
        Dispatcher.PushFrame(frame);
    }

    public static void InvokeFromWorker(Action action)
    {
        Exception? error = null;
        using var done = new ManualResetEventSlim(false);
        var thread = new Thread(() =>
        {
            try { action(); }
            catch (Exception ex) { error = ex; }
            finally { done.Set(); }
        });
        thread.IsBackground = true;
        thread.Start();
        if (!done.Wait(TimeSpan.FromSeconds(5)))
        {
            throw new TimeoutException("Worker thread did not finish callback within 5s");
        }
        if (error != null)
        {
            ExceptionDispatchInfo.Capture(error).Throw();
        }
    }
}
