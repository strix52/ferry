using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace Ferry;

internal enum WebHostState
{
    None,
    Creating,
    Active,
    Suspended,
    Failed,
}

internal enum WebHostFailure
{
    RuntimeMissing,
    Crashed,
}

internal sealed record WebHostInitPayload(
    DeviceIdentity Device,
    string Version,
    bool KeyTaken,
    bool ServerFailed,
    string? Theme);

internal sealed record WebHostConfig
{
    public required string ServerOrigin { get; init; }
    public required string PublicDir { get; init; }
    public string UserDataFolder { get; init; } = DefaultUserDataFolder;
    public TimeSpan SuspendDelay { get; init; } = TimeSpan.FromSeconds(30);
    public TimeSpan DisposeDelay { get; init; } = TimeSpan.FromMinutes(30);
    public TimeSpan ReadyRevealTimeout { get; init; } = TimeSpan.FromMilliseconds(2500);

    public static string DefaultUserDataFolder => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Ferry",
        "webview");
}

// Owns the WebView2 control lifecycle: lazy creation, __ferryHost injection,
// browser hardening, origin guards, suspend/resume, delayed dispose, and
// one-shot crash recovery.
internal sealed class WebHost : IDisposable
{
    // A second crash inside this window shows the reload panel instead of
    // looping. Ferry runs for weeks, so an old crash must not count.
    private static readonly TimeSpan CrashWindow = TimeSpan.FromMinutes(10);
    private const string ServerFailedHost = "ferry.invalid";
    private static readonly string ServerFailedUrl = $"{HostBridge.ServerFailedOrigin}/index.html";

    private readonly Panel _container;
    private readonly HostBridge _bridge;
    private readonly WebHostConfig _config;
    private readonly Func<WebHostInitPayload> _getInitPayload;
    private readonly Action<Uri> _openExternalLink;
    private readonly Action<WebHostFailure> _onFailure;
    private readonly Action<string> _log;

    private readonly DispatcherTimer _suspendTimer;
    private readonly DispatcherTimer _disposeTimer;
    private readonly DispatcherTimer _readyFallbackTimer;
    private readonly List<string> _pendingEvents = [];

    private WebView2? _webView;
    private CoreWebView2Environment? _environment;
    private string? _initScriptId;
    private string _currentBg;
    private bool _serverFailed;
    private bool _windowVisible;
    private bool _isBusy;
    private bool _pageReady;
    private bool _disposed;
    private DateTimeOffset? _lastCrash;
    private WebHostFailure? _failure;
    private int _generation;
    private DateTimeOffset? _hiddenSince;
    private uint? _lastBrowserProcessId;

    public WebHostState State { get; private set; } = WebHostState.None;
    public bool IsWebViewCreated => _webView is not null;
    public bool IsSuspended => _webView?.CoreWebView2?.IsSuspended == true;
    public bool IsBusy => _isBusy;
    public bool ServerFailed => _serverFailed;
    public int BlockedNavigations { get; private set; }
    public string AllowedOrigin => _serverFailed ? HostBridge.ServerFailedOrigin : _config.ServerOrigin;

    public event Action? PageReady;
    public event Action<WebHostState>? StateChanged;

    public WebHost(
        Panel container,
        HostBridge bridge,
        WebHostConfig config,
        string initialBg,
        bool serverFailed,
        Func<WebHostInitPayload> getInitPayload,
        Action<Uri> openExternalLink,
        Action<WebHostFailure> onFailure,
        Action<string>? log = null)
    {
        _container = container;
        _bridge = bridge;
        _config = config;
        _currentBg = initialBg;
        _serverFailed = serverFailed;
        _getInitPayload = getInitPayload;
        _openExternalLink = openExternalLink;
        _onFailure = onFailure;
        _log = log ?? App.Log;

        _suspendTimer = new DispatcherTimer { Interval = _config.SuspendDelay };
        _suspendTimer.Tick += async (_, _) =>
        {
            _suspendTimer.Stop();
            await TrySuspendIfIdleAsync();
        };

        _disposeTimer = new DispatcherTimer { Interval = _config.DisposeDelay };
        _disposeTimer.Tick += (_, _) =>
        {
            _disposeTimer.Stop();
            TryDisposeIfIdle();
        };

        _readyFallbackTimer = new DispatcherTimer { Interval = _config.ReadyRevealTimeout };
        _readyFallbackTimer.Tick += (_, _) =>
        {
            _readyFallbackTimer.Stop();
            if (_webView is not null && _windowVisible && State == WebHostState.Active)
                RevealWebView();
        };
    }

    public static bool IsRuntimeAvailable()
    {
        try
        {
            return !string.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString());
        }
        catch (WebView2RuntimeNotFoundException)
        {
            return false;
        }
        catch (Exception)
        {
            return false;
        }
    }

    public void SetBackgroundColor(string bgHex)
    {
        _currentBg = bgHex;
        if (_webView is not null)
            _webView.DefaultBackgroundColor = HostPreferences.ToDrawingColor(bgHex);
    }

    public async Task RefreshInitScriptAsync()
    {
        if (_webView?.CoreWebView2 is not { } core) return;
        var previous = _initScriptId;
        var script = BuildInitScript(_getInitPayload());
        _initScriptId = await core.AddScriptToExecuteOnDocumentCreatedAsync(script);
        if (!string.IsNullOrEmpty(previous))
            core.RemoveScriptToExecuteOnDocumentCreated(previous);
    }

    public async Task OnWindowShownAsync(bool sendFocus = false, bool openSettings = false)
    {
        if (_disposed) return;
        _windowVisible = true;
        _hiddenSince = null;
        _suspendTimer.Stop();
        _disposeTimer.Stop();

        if (State == WebHostState.Failed)
        {
            // The runtime may have been installed since the panel appeared.
            if (_failure != WebHostFailure.RuntimeMissing || !IsRuntimeAvailable()) return;
            SetState(WebHostState.None);
        }

        if (State == WebHostState.None)
        {
            QueueEvent(ActiveJson(true));
            if (sendFocus) QueueEvent(FocusJson);
            if (openSettings) QueueEvent(SettingsJson);
            await CreateAsync();
            return;
        }

        if (State == WebHostState.Creating)
        {
            QueueEvent(ActiveJson(true));
            if (sendFocus) QueueEvent(FocusJson);
            if (openSettings) QueueEvent(SettingsJson);
            return;
        }

        if (State == WebHostState.Suspended && _webView?.CoreWebView2 is { } core)
        {
            try
            {
                RevealWebView();
                if (core.IsSuspended) core.Resume();
                core.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal;
                SetState(WebHostState.Active);
                _log("webview resumed");
            }
            catch (Exception ex)
            {
                _log($"webview resume failed: {ex.Message}");
                DisposeWebViewInternal(resetState: true);
                QueueEvent(ActiveJson(true));
                if (sendFocus) QueueEvent(FocusJson);
                if (openSettings) QueueEvent(SettingsJson);
                await CreateAsync();
                return;
            }
        }
        else if (_webView is not null && _pageReady)
        {
            RevealWebView();
        }

        SendEventJson(ActiveJson(true));
        if (sendFocus) SendEventJson(FocusJson);
        if (openSettings) SendEventJson(SettingsJson);
    }

    public void OnWindowHidden()
    {
        if (_disposed) return;
        _windowVisible = false;
        _hiddenSince = DateTimeOffset.UtcNow;

        if (State == WebHostState.Active)
            SendEventJson(ActiveJson(false));

        if (State is WebHostState.Active or WebHostState.Creating or WebHostState.Suspended)
            ScheduleIdleTimers();
    }

    public void SetBusy(bool busy)
    {
        _isBusy = busy;
        if (busy)
        {
            _suspendTimer.Stop();
            _disposeTimer.Stop();
            return;
        }

        if (!_windowVisible && State is WebHostState.Active or WebHostState.Suspended)
            ScheduleIdleTimers();
    }

    public void NotifyReady()
    {
        _pageReady = true;
        _readyFallbackTimer.Stop();
        if (_webView is not null && _windowVisible && State == WebHostState.Active)
            RevealWebView();
        FlushPendingEvents();
        PageReady?.Invoke();
    }

    private void RevealWebView()
    {
        if (_webView is null) return;
        _webView.Visibility = Visibility.Visible;
        // Hidden -> Visible does not re-run arrange on HwndHost, which can leave
        // WebView2 unpainted with stale initial bounds until the window resizes.
        _webView.InvalidateMeasure();
        _webView.InvalidateArrange();
        _container.UpdateLayout();
    }

    public void SendActive(bool on) => SendEventJson(ActiveJson(on));
    public void SendFocus() => SendEventJson(FocusJson);
    public void SendSettings() => SendEventJson(SettingsJson);
    public void SendKeyTaken(bool on) => SendEventJson(KeyTakenJson(on));

    public async Task ReloadAfterCrashAsync()
    {
        if (_disposed) return;
        _lastCrash = null;
        DisposeWebViewInternal(resetState: true);
        if (_windowVisible)
            await CreateAsync();
    }

    public async Task SwitchToServerAsync()
    {
        _serverFailed = false;
        if (_webView?.CoreWebView2 is not { } core) return;

        try
        {
            core.ClearVirtualHostNameToFolderMapping(ServerFailedHost);
        }
        catch (Exception ex)
        {
            _log($"clear virtual host failed: {ex.Message}");
        }

        await RefreshInitScriptAsync();
        _pageReady = false;
        _readyFallbackTimer.Stop();
        _readyFallbackTimer.Start();
        // Navigate after the restart response finishes posting to the page.
        _ = _container.Dispatcher.BeginInvoke(() =>
        {
            if (!_disposed && _webView?.CoreWebView2 == core)
                core.Navigate(_config.ServerOrigin + "/");
        });
    }

    // Returns the PIDs of running WebView2 processes for this host (used by tests).
    internal IReadOnlyList<int> GetWebViewProcessIds()
    {
        var pids = new HashSet<int>();
        if (_environment is not null)
        {
            try
            {
                foreach (var info in _environment.GetProcessInfos())
                {
                    if (info.ProcessId > 0) pids.Add(info.ProcessId);
                }
            }
            catch (Exception) { }
        }
        if (_lastBrowserProcessId is > 0 and var browserPid)
        {
            pids.Add((int)browserPid);
        }
        return pids.ToList();
    }

    internal async Task<bool> TrySuspendNowForTestingAsync() => await TrySuspendIfIdleAsync();
    internal void DisposeWebViewNowForTesting() => DisposeWebViewInternal(resetState: true);
    internal async Task<string?> ExecuteScriptForTestingAsync(string script) =>
        _webView?.CoreWebView2 is { } core ? await core.ExecuteScriptAsync(script) : null;

    private async Task CreateAsync()
    {
        if (_disposed || State is WebHostState.Creating or WebHostState.Active) return;

        var gen = ++_generation;
        SetState(WebHostState.Creating);
        _pageReady = false;

        if (!IsRuntimeAvailable())
        {
            _log("webview2 runtime not found");
            Fail(WebHostFailure.RuntimeMissing);
            return;
        }

        WebView2? webView = null;
        try
        {
            Directory.CreateDirectory(_config.UserDataFolder);
            var env = await CoreWebView2Environment.CreateAsync(
                browserExecutableFolder: null,
                userDataFolder: _config.UserDataFolder);

            if (_disposed || gen != _generation) return;

            webView = new WebView2
            {
                DefaultBackgroundColor = HostPreferences.ToDrawingColor(_currentBg),
                Visibility = Visibility.Hidden,
            };
            _container.Children.Clear();
            _container.Children.Add(webView);
            _webView = webView;
            _environment = env;

            await webView.EnsureCoreWebView2Async(env);

            if (_disposed || gen != _generation || _webView != webView)
            {
                CleanupControl(webView);
                return;
            }

            var core = webView.CoreWebView2;
            _lastBrowserProcessId = core.BrowserProcessId;
            ConfigureSettings(core.Settings);

            _initScriptId = await core.AddScriptToExecuteOnDocumentCreatedAsync(
                BuildInitScript(_getInitPayload()));

            if (_disposed || gen != _generation || _webView != webView)
            {
                CleanupControl(webView);
                return;
            }

            core.NavigationStarting += Core_NavigationStarting;
            core.NewWindowRequested += Core_NewWindowRequested;
            core.WebMessageReceived += Core_WebMessageReceived;
            core.ProcessFailed += Core_ProcessFailed;

            if (_serverFailed)
            {
                core.SetVirtualHostNameToFolderMapping(
                    ServerFailedHost,
                    _config.PublicDir,
                    CoreWebView2HostResourceAccessKind.Allow);
            }

            SetState(WebHostState.Active);
            _readyFallbackTimer.Stop();
            _readyFallbackTimer.Start();

            var targetUrl = _serverFailed ? ServerFailedUrl : _config.ServerOrigin + "/";
            core.Navigate(targetUrl);
            _log($"webview navigating to {targetUrl}");

            if (!_windowVisible)
                ScheduleIdleTimers();
        }
        catch (WebView2RuntimeNotFoundException)
        {
            _log("webview2 runtime missing during create");
            DisposeWebViewInternal(resetState: false);
            Fail(WebHostFailure.RuntimeMissing);
        }
        catch (Exception ex)
        {
            _log($"webview create failed: {ex.Message}");
            if (webView is not null && _webView == webView)
                DisposeWebViewInternal(resetState: false);
            else if (webView is not null)
                CleanupControl(webView);

            Fail(WebHostFailure.Crashed);
        }
    }

    private static void ConfigureSettings(CoreWebView2Settings settings)
    {
        settings.IsNonClientRegionSupportEnabled = true;
        settings.IsWebMessageEnabled = true;
        settings.IsScriptEnabled = true;
        settings.IsZoomControlEnabled = false;
        settings.IsPinchZoomEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.IsSwipeNavigationEnabled = false;
        settings.IsBuiltInErrorPageEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
#if DEBUG
        settings.AreDevToolsEnabled = true;
        settings.AreDefaultContextMenusEnabled = true;
#else
        settings.AreDevToolsEnabled = false;
        settings.AreDefaultContextMenusEnabled = false;
#endif
    }

    private void Core_NavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (!HostBridge.IsAllowedOrigin(e.Uri, AllowedOrigin))
        {
            e.Cancel = true;
            BlockedNavigations++;
            _log($"blocked navigation outside allowed origin");
        }
    }

    private void Core_NewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        if (HostBridge.TryParseHttpUrl(e.Uri, out var uri))
            _openExternalLink(uri);
    }

    private async void Core_WebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        var core = sender as CoreWebView2;
        if (_disposed || core is null || _webView?.CoreWebView2 != core) return;

        var json = e.WebMessageAsJson;
        var source = e.Source;
        // Leave the browser's event before acting: Save As runs its own message
        // loop, and WebView2 raises no further events while a handler is open.
        await Dispatcher.Yield(DispatcherPriority.Normal);
        if (_disposed || _webView?.CoreWebView2 != core) return;

        string? response;
        try
        {
            response = await _bridge.HandleAsync(json, source);
        }
        catch (Exception ex)
        {
            _log($"bridge unhandled error: {ex.Message}");
            return;
        }

        if (response is null || _disposed || _webView?.CoreWebView2 != core) return;

        try
        {
            core.PostWebMessageAsJson(response);
        }
        catch (Exception ex)
        {
            _log($"post web message failed: {ex.Message}");
        }
    }

    private void Core_ProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        if (_disposed) return;
        if (e.ProcessFailedKind is not (CoreWebView2ProcessFailedKind.BrowserProcessExited
            or CoreWebView2ProcessFailedKind.RenderProcessExited))
        {
            _log($"webview non-fatal process event: {e.ProcessFailedKind}");
            return;
        }

        _log($"webview process failed: {e.ProcessFailedKind}");
        // Dispose outside the control's own event.
        var failed = _webView;
        _ = _container.Dispatcher.BeginInvoke(() =>
        {
            if (!_disposed && failed is not null && _webView == failed) RecoverFromCrash();
        });
    }

    private void RecoverFromCrash()
    {
        var now = DateTimeOffset.UtcNow;
        var repeated = _lastCrash is { } last && now - last < CrashWindow;
        _lastCrash = now;
        DisposeWebViewInternal(resetState: true);

        if (!_windowVisible) return; // the next show builds a fresh one
        if (!repeated)
        {
            _ = CreateAsync();
            return;
        }

        Fail(WebHostFailure.Crashed);
    }

    private void Fail(WebHostFailure failure)
    {
        _failure = failure;
        SetState(WebHostState.Failed);
        _onFailure(failure);
    }

    private void ScheduleIdleTimers()
    {
        if (_isBusy || _windowVisible || _disposed) return;

        var elapsed = _hiddenSince is { } since
            ? DateTimeOffset.UtcNow - since
            : TimeSpan.Zero;

        if (State == WebHostState.Active)
        {
            var remainingSuspend = _config.SuspendDelay - elapsed;
            if (remainingSuspend <= TimeSpan.Zero)
            {
                _ = TrySuspendIfIdleAsync();
            }
            else
            {
                _suspendTimer.Interval = remainingSuspend;
                _suspendTimer.Stop();
                _suspendTimer.Start();
            }
        }

        var remainingDispose = _config.DisposeDelay - elapsed;
        if (remainingDispose <= TimeSpan.Zero)
        {
            TryDisposeIfIdle();
        }
        else
        {
            _disposeTimer.Interval = remainingDispose;
            _disposeTimer.Stop();
            _disposeTimer.Start();
        }
    }

    private async Task<bool> TrySuspendIfIdleAsync()
    {
        if (_disposed || _windowVisible || _isBusy || State != WebHostState.Active) return false;
        if (_webView?.CoreWebView2 is not { } core) return false;

        var gen = _generation;
        try
        {
            // CoreWebView2.TrySuspendAsync requires controller IsVisible == false.
            _webView.Visibility = Visibility.Hidden;
            core.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Low;
            var suspended = await core.TrySuspendAsync();

            if (_disposed || gen != _generation || _webView?.CoreWebView2 != core) return false;

            if (_windowVisible || _isBusy)
            {
                if (core.IsSuspended) core.Resume();
                core.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal;
                if (_windowVisible) RevealWebView();
                return false;
            }

            SetState(WebHostState.Suspended);
            _log($"webview suspended (ok={suspended})");
            return suspended;
        }
        catch (Exception ex)
        {
            _log($"webview suspend failed: {ex.Message}");
            return false;
        }
    }

    private void TryDisposeIfIdle()
    {
        if (_disposed || _windowVisible || _isBusy) return;
        if (State is not (WebHostState.Active or WebHostState.Suspended)) return;

        _log("webview disposed after idle timeout");
        DisposeWebViewInternal(resetState: true);
    }

    private void SendEventJson(string json)
    {
        if (_disposed) return;
        if (!_pageReady || State != WebHostState.Active || _webView?.CoreWebView2 is not { } core)
        {
            if (State is WebHostState.Creating or WebHostState.Active)
                QueueEvent(json);
            return;
        }

        try
        {
            core.PostWebMessageAsJson(json);
        }
        catch (Exception ex)
        {
            _log($"send event failed: {ex.Message}");
        }
    }

    private void QueueEvent(string json) => _pendingEvents.Add(json);

    private void FlushPendingEvents()
    {
        if (_pendingEvents.Count == 0 || _webView?.CoreWebView2 is not { } core || State != WebHostState.Active)
            return;
        var batch = _pendingEvents.ToList();
        _pendingEvents.Clear();
        foreach (var json in batch)
        {
            try { core.PostWebMessageAsJson(json); }
            catch (Exception ex) { _log($"flush event failed: {ex.Message}"); }
        }
    }

    private void DisposeWebViewInternal(bool resetState)
    {
        _generation++;
        _suspendTimer.Stop();
        _disposeTimer.Stop();
        _readyFallbackTimer.Stop();
        _pendingEvents.Clear();
        _pageReady = false;
        _initScriptId = null;

        var webView = _webView;
        _webView = null;
        _environment = null;

        if (webView is not null)
            CleanupControl(webView);

        if (resetState)
            SetState(WebHostState.None);
    }

    private void CleanupControl(WebView2 webView)
    {
        try
        {
            if (webView.CoreWebView2 is { } core)
            {
                core.NavigationStarting -= Core_NavigationStarting;
                core.NewWindowRequested -= Core_NewWindowRequested;
                core.WebMessageReceived -= Core_WebMessageReceived;
                core.ProcessFailed -= Core_ProcessFailed;
            }
        }
        catch (Exception) { }

        try
        {
            _container.Children.Remove(webView);
        }
        catch (Exception) { }

        try
        {
            webView.Dispose();
        }
        catch (Exception) { }
    }

    private void SetState(WebHostState state)
    {
        if (State == state) return;
        State = state;
        StateChanged?.Invoke(state);
    }

    internal static string BuildInitScript(WebHostInitPayload payload)
    {
        var json = JsonSerializer.Serialize(new
        {
            v = 1,
            device = new { id = payload.Device.Id, name = payload.Device.Name },
            version = payload.Version,
            keyTaken = payload.KeyTaken,
            serverFailed = payload.ServerFailed,
            theme = payload.Theme,
        });
        return $"window.__ferryHost = {json};";
    }

    private static string ActiveJson(bool on) =>
        on ? """{"ev":"active","on":true}""" : """{"ev":"active","on":false}""";

    private static string KeyTakenJson(bool on) =>
        on ? """{"ev":"keyTaken","on":true}""" : """{"ev":"keyTaken","on":false}""";

    private const string FocusJson = """{"ev":"focus"}""";
    private const string SettingsJson = """{"ev":"settings"}""";

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        DisposeWebViewInternal(resetState: true);
    }
}
