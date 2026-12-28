using System.Runtime.InteropServices;
using System.Security.Principal;

namespace Ferry;

// One Ferry per user, session and port. The port is part of the name so a
// sandbox on another port still runs beside the real one.
//
// The mutex says who owns the port; the event asks the owner to show its
// window. The owner creates the event right after it takes the mutex and closes
// it at the start of shutdown, so "mutex held, no event" means the owner is
// starting or stopping, and a second launch waits to see which.
internal sealed class SingleInstance : IDisposable
{
    // Longer than Kestrel's 30 s shutdown limit: until then the port is taken.
    private static readonly TimeSpan OwnerWait = TimeSpan.FromSeconds(40);
    private static readonly NamedWaitHandleOptions Scope = new()
    {
        CurrentUserOnly = true,
        CurrentSessionOnly = true,
    };

    private readonly Mutex _mutex;
    private EventWaitHandle? _showRequested;
    private RegisteredWaitHandle? _listener;
    private bool _disposed;

    private SingleInstance(Mutex mutex, EventWaitHandle showRequested)
    {
        _mutex = mutex;
        _showRequested = showRequested;
    }

    public static SingleInstance? Acquire(int port, bool showWindow)
    {
        using var identity = WindowsIdentity.GetCurrent();
        return Acquire($"Ferry.Desktop.{identity.User}.{port}", showWindow, OwnerWait);
    }

    // Null means another instance owns the name and this one must exit. A mutex
    // belongs to the thread that took it, so Dispose on the acquiring thread.
    internal static SingleInstance? Acquire(string name, bool showWindow, TimeSpan ownerWait)
    {
        Mutex? mutex = null;
        try
        {
            mutex = new Mutex(false, name + ".owner", Scope);
            var waited = System.Diagnostics.Stopwatch.StartNew();
            while (true)
            {
                if (TryOwn(mutex))
                {
                    var owner = new SingleInstance(
                        mutex, new EventWaitHandle(false, EventResetMode.AutoReset, name + ".show", Scope));
                    mutex = null;
                    return owner;
                }
                if (!showWindow || SignalOwner(name) || waited.Elapsed >= ownerWait) return null;
                Thread.Sleep(50);
            }
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or WaitHandleCannotBeOpenedException)
        {
            // The name exists but is out of reach, for example an elevated Ferry.
            App.Log($"single instance: {ex.Message}");
            return null;
        }
        finally { mutex?.Dispose(); }
    }

    private static bool TryOwn(Mutex mutex)
    {
        try { return mutex.WaitOne(0); }
        // The last owner died without releasing it. Ownership still passed here.
        catch (AbandonedMutexException) { return true; }
    }

    private static bool SignalOwner(string name)
    {
        if (!EventWaitHandle.TryOpenExisting(name + ".show", Scope, out var showRequested)) return false;
        using (showRequested)
        {
            // Windows refuses SetForegroundWindow from a background process
            // unless the process the user just launched hands over that right.
            AllowSetForegroundWindow(AnyProcess);
            showRequested.Set();
        }
        return true;
    }

    // The event stays set until a listener consumes it, so a request made while
    // the owner was still starting is delivered here. Runs on a pool thread.
    public void OnShowRequested(Action show)
    {
        if (_showRequested is null) return;
        _listener = ThreadPool.RegisterWaitForSingleObject(
            _showRequested, (_, _) => show(), null, Timeout.Infinite, executeOnlyOnce: false);
    }

    public void StopListening()
    {
        _listener?.Unregister(null);
        _listener = null;
        _showRequested?.Dispose();
        _showRequested = null;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        StopListening();
        _mutex.ReleaseMutex();
        _mutex.Dispose();
    }

    private const uint AnyProcess = uint.MaxValue; // ASFW_ANY

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AllowSetForegroundWindow(uint processId);
}
