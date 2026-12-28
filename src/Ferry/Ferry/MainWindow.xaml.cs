using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace Ferry;

internal sealed record MainWindowLaunchOptions
{
    public static readonly MainWindowLaunchOptions Default = new();

    public DeviceIdentity? Device { get; init; }
    public string? DevicePath { get; init; }
    public string? HostPreferencesPath { get; init; }
    public string? WebViewUserDataFolder { get; init; }
    public string? BaseAddress { get; init; }
    public string? PublicDir { get; init; }
    public string? SessionFilesRoot { get; init; }
    public bool? ServerFailed { get; init; }
    public Func<Task<bool>>? RestartServerAsync { get; init; }
    public Func<int, (bool Found, string Path, string? Filename)>? ResolveLocalFile { get; init; }
    public bool EnableTrayAndHotkeys { get; init; } = true;
    public bool EnableAutoBoot { get; init; } = true;
    public bool EnableChromeEffects { get; init; } = true;
    public TimeSpan? SuspendDelay { get; init; }
    public TimeSpan? DisposeDelay { get; init; }
    public TimeSpan? ReadyRevealTimeout { get; init; }
}

public partial class MainWindow : Window, IHostActions
{
    private const string WebView2DownloadUrl = "https://developer.microsoft.com/microsoft-edge/webview2/";
    private const int FrameResizeStripPx = 5;

    private const ModifierKeys SummonMods = ModifierKeys.Control | ModifierKeys.Alt;
    private const ModifierKeys LegacySendMods = SummonMods | ModifierKeys.Shift;
    private const Key SummonKey = Key.F;
    private const Key SendClipboardKey = Key.V;

    private static readonly TimeSpan NotifyQuietPeriod = TimeSpan.FromSeconds(3);
    private static readonly TimeSpan NotifyMaxHold = TimeSpan.FromSeconds(15);

    private readonly string _devicePath;
    private readonly string _hostPrefsPath;
    private readonly string _baseAddress;
    private readonly string _publicDir;
    private readonly bool _enableTrayAndHotkeys;
    private readonly bool _enableAutoBoot;
    private readonly bool _enableChromeEffects;
    private readonly Func<Task<bool>> _restartServerAsync;
    private readonly Func<int, (bool Found, string Path, string? Filename)> _resolveLocalFile;

    private readonly CancellationTokenSource _cts = new();
    private readonly SessionFiles _sessionFiles;
    private readonly TransferQueue _transfers;
    private readonly FerryClient _client;
    private readonly HostBridge _bridge;
    private readonly WebHost _webHost;

    private DeviceIdentity _device;
    private HostThemeState _theme;
    private HotkeyManager? _hotkeys;
    private TrayIcon? _tray;
    private HwndSource? _hwndSource;
    private CancellationTokenSource? _watchCts;

    private bool _bootStarted;
    private bool _watchRunning;
    private bool _exiting;
    private bool _saidWhereItWent;
    private bool _keyTaken;
    private bool _pendingFocusOnShow;
    private bool _pendingSettingsOnShow;
    private WebHostFailure? _currentFailure;

    private readonly List<FerryMessage> _notifyBatch = [];
    private DateTime _notifyBatchStarted;
    private DispatcherTimer? _notifyTimer;
    private bool _notifyTimerHooked;

    internal bool HasTrayIcon => _tray is { Ok: true };
    internal bool KeyTaken => _keyTaken;
    internal WebHost WebHost => _webHost;

    public MainWindow() : this(null)
    {
    }

    internal MainWindow(MainWindowLaunchOptions? options)
    {
        options ??= MainWindowLaunchOptions.Default;

        _devicePath = options.DevicePath ?? DeviceIdentity.DefaultPath;
        _hostPrefsPath = options.HostPreferencesPath ?? HostPreferences.DefaultPath;
        _device = options.Device ?? DeviceIdentity.LoadOrCreate(_devicePath);
        _baseAddress = (options.BaseAddress ?? FerryEndpoint.BaseAddress).TrimEnd('/');
        _publicDir = options.PublicDir ?? App.PublicDir;
        _enableTrayAndHotkeys = options.EnableTrayAndHotkeys;
        _enableAutoBoot = options.EnableAutoBoot;
        _enableChromeEffects = options.EnableChromeEffects;

        _restartServerAsync = options.RestartServerAsync ?? (() =>
            Application.Current is App app ? app.TryRestartServerAsync() : Task.FromResult(false));
        _resolveLocalFile = options.ResolveLocalFile ?? (id =>
        {
            if (Application.Current is App app && app.TryGetLocalFile(id, out var path, out var filename))
                return (true, path, filename);
            return (false, "", null);
        });

        _theme = HostPreferences.Load(_hostPrefsPath, App.DetectDark);
        _sessionFiles = new SessionFiles(options.SessionFilesRoot ?? SessionFiles.DefaultRoot);
        _transfers = new TransferQueue(RunTransferAsync, () => { }, OnTransferFinished, _cts.Token);
        _client = new FerryClient(App.Log, _baseAddress)
        {
            SenderId = _device.Id,
            SenderName = _device.Name,
        };

        var serverFailed = options.ServerFailed ?? App.ServerFailed;
        InitializeComponent();

        ApplyWindowBackground(_theme.Bg);
        UpdateFramePadding();

        var webConfig = new WebHostConfig
        {
            ServerOrigin = _baseAddress,
            PublicDir = _publicDir,
            UserDataFolder = options.WebViewUserDataFolder ?? WebHostConfig.DefaultUserDataFolder,
            SuspendDelay = options.SuspendDelay ?? TimeSpan.FromSeconds(30),
            DisposeDelay = options.DisposeDelay ?? TimeSpan.FromMinutes(30),
            ReadyRevealTimeout = options.ReadyRevealTimeout ?? TimeSpan.FromMilliseconds(2500),
        };

        // Bridge queries WebHost.AllowedOrigin so https://ferry.invalid counts
        // as own origin only while in the serverFailed state.
        WebHost? webHost = null;
        _bridge = new HostBridge(this, () => webHost?.AllowedOrigin ?? _baseAddress, App.Log);
        _webHost = webHost = new WebHost(
            WebContainer,
            _bridge,
            webConfig,
            _theme.Bg,
            serverFailed,
            BuildInitPayload,
            OpenExternalUri,
            ShowFailurePanel,
            App.Log);

        FallbackPrimaryButton.Click += async (_, _) => await OnFallbackPrimaryClickAsync();
        FallbackBrowserButton.Click += (_, _) => OpenExternalUri(new Uri(_baseAddress + "/"));
        FallbackCloseButton.Click += (_, _) => Close();

        SourceInitialized += (_, _) =>
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            _hwndSource = HwndSource.FromHwnd(hwnd);
            _hwndSource?.AddHook(WindowProc);

            if (_enableChromeEffects)
                ApplyChrome();
            if (_enableTrayAndHotkeys)
                SetUpTrayAndHotkeys();
        };

        if (_enableChromeEffects)
            App.ThemeChanged += OnAppThemeChanged;

        StateChanged += (_, _) => UpdateFramePadding();
        Activated += (_, _) => _webHost.SendActive(true);
        Deactivated += (_, _) => _webHost.SendActive(false);

        IsVisibleChanged += (_, _) =>
        {
            if (IsVisible)
            {
                var focus = _pendingFocusOnShow || IsActive;
                var settings = _pendingSettingsOnShow;
                _pendingFocusOnShow = false;
                _pendingSettingsOnShow = false;
                // A missing runtime is checked again on each show; the panel
                // comes back if it is still missing.
                if (_currentFailure == WebHostFailure.RuntimeMissing && WebHost.IsRuntimeAvailable())
                {
                    _currentFailure = null;
                    FallbackPanel.Visibility = Visibility.Collapsed;
                }
                _ = _webHost.OnWindowShownAsync(sendFocus: focus, openSettings: settings);
            }
            else
            {
                _webHost.OnWindowHidden();
            }
        };

        Closing += MainWindow_Closing;

        if (_enableAutoBoot)
            Loaded += (_, _) => StartBoot();

        Closed += (_, _) =>
        {
            if (_enableChromeEffects)
                App.ThemeChanged -= OnAppThemeChanged;
            _hwndSource?.RemoveHook(WindowProc);
            _hwndSource = null;
            _notifyTimer?.Stop();
            _hotkeys?.Dispose();
            _tray?.Dispose();
            _webHost.Dispose();
            _watchCts?.Cancel();
            _watchCts?.Dispose();
            _cts.Cancel();
            _client.Dispose();
            _sessionFiles.Dispose();
        };
    }

    private WebHostInitPayload BuildInitPayload() => new(
        _device,
        App.VersionString,
        _keyTaken,
        _webHost.ServerFailed,
        _theme.Mode);

    internal void StartBoot()
    {
        if (!_enableAutoBoot || _bootStarted) return;
        _bootStarted = true;
        ToastRegistration.Ensure();
        if (!_webHost.ServerFailed)
            StartWatchLoop();
    }

    private void StartWatchLoop()
    {
        if (_watchRunning || _cts.IsCancellationRequested) return;
        _watchRunning = true;
        _watchCts?.Dispose();
        _watchCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
        _ = WatchLoopAsync(_watchCts.Token);
    }

    private void RestartWatchLoop()
    {
        if (!_watchRunning) return;
        _watchCts?.Cancel();
        _watchCts?.Dispose();
        _watchCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
        _ = WatchLoopAsync(_watchCts.Token);
    }

    private void SetUpTrayAndHotkeys()
    {
        _tray = new TrayIcon(
            "Ferry",
            onShow: () => ShowAndActivate(),
            onConnectPhone: () => ShowAndActivate(openSettings: true),
            onSendClipboard: () => _ = SendClipboardAsync(),
            onExit: ExitApp);

        _hotkeys = new HotkeyManager(this);
        _hotkeys.TryRegister(SummonMods, SummonKey, Summon);
        var sendV = _hotkeys.TryRegister(SummonMods, SendClipboardKey, () => _ = SendClipboardAsync());
        _keyTaken = !sendV;
        // Legacy shortcut stays active silently; keyTaken reports only Ctrl+Alt+V.
        _hotkeys.TryRegister(LegacySendMods, SummonKey, () => _ = SendClipboardAsync());
    }

    private void Summon()
    {
        if (IsVisible && IsActive)
        {
            Close();
            return;
        }
        ShowAndActivate();
    }

    internal void ShowAndActivate(bool openSettings = false)
    {
        var wasVisible = IsVisible;
        if (!wasVisible)
        {
            _pendingFocusOnShow = true;
            _pendingSettingsOnShow = openSettings;
            Show();
        }
        if (WindowState == WindowState.Minimized)
            WindowState = WindowState.Normal;

        Activate();
        // Windows only grants foreground rights to the hotkey thread briefly;
        // the Topmost flip brings the window up even when Activate only flashes.
        Topmost = true;
        Topmost = false;

        if (wasVisible)
            _ = _webHost.OnWindowShownAsync(sendFocus: true, openSettings: openSettings);
    }

    private void ExitApp()
    {
        _exiting = true;
        Close();
    }

    private void MainWindow_Closing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        if (_exiting || _tray is not { Ok: true }) return;
        e.Cancel = true;
        Hide();
        if (_saidWhereItWent) return;
        _saidWhereItWent = true;
        _tray.Notify("Ferry is still running",
            $"{HotkeyManager.Describe(SummonMods, SummonKey)} opens it. Exit from the tray.");
    }

    private void ApplyWindowBackground(string bgHex)
    {
        var brush = new SolidColorBrush(HostPreferences.ToWpfColor(bgHex));
        brush.Freeze();
        Background = brush;
        FrameBorder.Background = brush;

        var fg = new SolidColorBrush(_theme.Dark
            ? Color.FromRgb(0xd6, 0xe5, 0xdc)
            : Color.FromRgb(0x0b, 0x2a, 0x1f));
        fg.Freeze();
        Foreground = fg;
    }

    private void ApplyChrome()
    {
        if (new WindowInteropHelper(this).Handle == IntPtr.Zero) return;
        WindowEffects.Apply(this, _theme.Dark, _theme.Bg);
    }

    private void OnAppThemeChanged()
    {
        if (_theme.Mode is null or "system" && App.IsDark != _theme.Dark)
        {
            _theme = new HostThemeState(_theme.Mode, App.IsDark, HostPreferences.DefaultBg(App.IsDark));
            ApplyWindowBackground(_theme.Bg);
            _webHost.SetBackgroundColor(_theme.Bg);
            if (_enableChromeEffects) ApplyChrome();
        }
    }

    private void UpdateFramePadding()
    {
        FrameBorder.Padding = WindowState == WindowState.Maximized
            ? new Thickness(0)
            : new Thickness(FrameResizeStripPx);
    }

    private void ShowFailurePanel(WebHostFailure failure)
    {
        _currentFailure = failure;
        if (failure == WebHostFailure.RuntimeMissing)
        {
            FallbackTitle.Text = "Microsoft Edge WebView2 is needed.";
            FallbackBody.Text = "Install the WebView2 Runtime to show Ferry in this window, or open Ferry in your browser.";
            FallbackPrimaryButton.Content = "Download WebView2";
        }
        else
        {
            FallbackTitle.Text = "Ferry's display stopped unexpectedly.";
            FallbackBody.Text = "Reload the window to try again, or open Ferry in your browser.";
            FallbackPrimaryButton.Content = "Reload";
        }
        FallbackPanel.Visibility = Visibility.Visible;
    }

    private async Task OnFallbackPrimaryClickAsync()
    {
        if (_currentFailure == WebHostFailure.RuntimeMissing)
        {
            OpenExternalUri(new Uri(WebView2DownloadUrl));
            return;
        }
        FallbackPanel.Visibility = Visibility.Collapsed;
        await _webHost.ReloadAfterCrashAsync();
    }

    private void FallbackPanel_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ButtonState == MouseButtonState.Pressed && e.OriginalSource == FallbackPanel)
            DragMove();
    }

    // ---------- IHostActions ----------

    public Task OpenFileAsync(int messageId)
    {
        var (found, path, _) = _resolveLocalFile(messageId);
        if (!found) throw new HostActionException("File unavailable.");

        try
        {
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
            return Task.CompletedTask;
        }
        catch (Exception ex)
        {
            App.Log($"open file {messageId} failed: {ex.Message}");
            throw new HostActionException("Could not open file.");
        }
    }

    public Task ShowInFolderAsync(int messageId)
    {
        var (found, path, _) = _resolveLocalFile(messageId);
        if (!found) throw new HostActionException("File unavailable.");

        var pidl = ILCreateFromPathW(path);
        if (pidl == IntPtr.Zero)
            throw new HostActionException("Could not locate file.");

        try
        {
            var hr = SHOpenFolderAndSelectItems(pidl, 0, IntPtr.Zero, 0);
            if (hr != 0)
            {
                App.Log($"show in folder {messageId} failed: hr=0x{hr:X8}");
                throw new HostActionException("Could not open folder.");
            }
            return Task.CompletedTask;
        }
        finally
        {
            ILFree(pidl);
        }
    }

    public async Task<bool> SaveAsAsync(int messageId)
    {
        var (found, sourcePath, filename) = _resolveLocalFile(messageId);
        if (!found) throw new HostActionException("File unavailable.");

        var dialog = new Microsoft.Win32.SaveFileDialog
        {
            FileName = string.IsNullOrWhiteSpace(filename) ? Path.GetFileName(sourcePath) : filename,
            InitialDirectory = FerryPaths.EnsureDownloadDirectory(),
        };
        if (dialog.ShowDialog(this) != true)
            return false;

        var destPath = dialog.FileName;
        if (string.Equals(Path.GetFullPath(sourcePath), Path.GetFullPath(destPath), StringComparison.OrdinalIgnoreCase))
            return true;

        try
        {
            await Task.Run(() => CopyFileAsync(sourcePath, destPath, _cts.Token), _cts.Token);
            return true;
        }
        catch (OperationCanceledException)
        {
            throw new HostActionException("Save cancelled.");
        }
        catch (Exception ex)
        {
            App.Log($"save as {messageId} failed: {ex.Message}");
            throw new HostActionException("Could not save file.");
        }
    }

    public Task CopyPathAsync(int messageId)
    {
        var (found, path, _) = _resolveLocalFile(messageId);
        if (!found) throw new HostActionException("File unavailable.");
        if (!TrySetClipboardText(path))
            throw new HostActionException("Could not copy path.");
        return Task.CompletedTask;
    }

    public Task CopyImageAsync(int messageId)
    {
        var (found, path, _) = _resolveLocalFile(messageId);
        if (!found) throw new HostActionException("File unavailable.");

        BitmapImage bitmap;
        try
        {
            using var stream = new FileStream(
                path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            bitmap = new BitmapImage();
            bitmap.BeginInit();
            bitmap.CacheOption = BitmapCacheOption.OnLoad;
            bitmap.StreamSource = stream;
            bitmap.EndInit();
            bitmap.Freeze();
        }
        catch (Exception ex)
        {
            App.Log($"copy image decode {messageId} failed: {ex.Message}");
            throw new HostActionException("Could not read image.");
        }

        if (!TrySetClipboardImage(bitmap))
            throw new HostActionException("Could not copy image.");
        return Task.CompletedTask;
    }

    public Task CopyTextAsync(string text)
    {
        if (!TrySetClipboardText(text))
            throw new HostActionException("Could not copy text.");
        return Task.CompletedTask;
    }

    public Task OpenLinkAsync(Uri uri)
    {
        try
        {
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
            return Task.CompletedTask;
        }
        catch (Exception ex)
        {
            App.Log($"open link failed: {ex.Message}");
            throw new HostActionException("Could not open link.");
        }
    }

    public Task WindowActionAsync(string action)
    {
        switch (action)
        {
            case "min":
                WindowState = WindowState.Minimized;
                break;
            case "max":
                WindowState = WindowState == WindowState.Maximized
                    ? WindowState.Normal
                    : WindowState.Maximized;
                break;
            case "hide":
                Close();
                break;
        }
        return Task.CompletedTask;
    }

    public async Task ApplyThemeAsync(string mode, bool dark, string bg)
    {
        _theme = new HostThemeState(mode, dark, bg);
        HostPreferences.Save(_hostPrefsPath, mode, dark, bg);
        ApplyWindowBackground(bg);
        _webHost.SetBackgroundColor(bg);
        App.SetHostTheme(mode, dark, bg);
        if (_enableChromeEffects) ApplyChrome();
        await _webHost.RefreshInitScriptAsync();
    }

    public async Task RenameDeviceAsync(string name)
    {
        var renamed = new DeviceIdentity(_device.Id, name);
        renamed.Save(_devicePath);
        _device = renamed;
        _client.SenderName = name;
        await _webHost.RefreshInitScriptAsync();
        RestartWatchLoop();
    }

    public Task SetBusyAsync(bool on)
    {
        _webHost.SetBusy(on);
        return Task.CompletedTask;
    }

    public async Task RestartServerAsync()
    {
        var ok = await _restartServerAsync();
        if (!ok) throw new HostActionException("Could not start server.");
        await _webHost.SwitchToServerAsync();
        if (_bootStarted) StartWatchLoop();
    }

    public Task NotifyReadyAsync()
    {
        _webHost.NotifyReady();
        return Task.CompletedTask;
    }

    // ---------- Clipboard send (native hotkey + tray) ----------

    private async Task SendClipboardAsync()
    {
        try
        {
            if (await PasteNonTextAsync() is { } outcomes)
            {
                if (_cts.IsCancellationRequested) return;
                var (title, body) = TransferText.ClipboardResult(outcomes);
                _tray?.Notify(title, body);
                return;
            }
        }
        catch (ExternalException)
        {
            _tray?.Notify("Send failed", "Ferry could not read the clipboard.");
            return;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            App.Log($"clipboard image: {ex.Message}");
            _tray?.Notify("Send failed", "Ferry could not save the clipboard's image.");
            return;
        }

        var text = TryGetClipboardText()?.Trim();
        if (string.IsNullOrEmpty(text))
        {
            _tray?.Notify("Nothing to send", "There is no text or file on the clipboard.");
            return;
        }
        try
        {
            await _client.SendMessageAsync(text, _device.Id, _device.Name, _cts.Token);
            _tray?.Notify("Sent to Ferry", Preview(text));
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            _tray?.Notify("Send failed", "Ferry could not reach the server on this laptop.");
        }
    }

    private async Task<TransferOutcome[]?> PasteNonTextAsync()
    {
        if (Clipboard.ContainsFileDropList())
        {
            var paths = Clipboard.GetFileDropList().Cast<string>().ToList();
            return await _transfers.EnqueueAsync(paths.Select(path => new UploadTransfer(path)));
        }
        if (!Clipboard.ContainsImage()) return null;
        if (Clipboard.GetImage() is not { } image) return [];

        var path = _sessionFiles.NewPath($"Ferry paste {DateTime.Now:yyyy-MM-dd-HH-mm-ss}.png");
        using (var stream = File.Create(path))
        {
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(image));
            encoder.Save(stream);
        }
        return await _transfers.EnqueueAsync([new UploadTransfer(path, DeleteAfter: true)]);
    }

    private Task RunTransferAsync(TransferItem item, CancellationToken ct) =>
        _client.UploadFileAsync(item.Path, _device.Id, _device.Name, progress: null, ct);

    private void OnTransferFinished(TransferItem item, TransferOutcome outcome)
    {
        if (item is UploadTransfer { DeleteAfter: true } upload && outcome != TransferOutcome.Failed)
            SessionFiles.Remove(upload.Path);
    }

    // ---------- Background presence watch + inbound notifications ----------

    private async Task WatchLoopAsync(CancellationToken ct)
    {
        var attempts = 0;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await _client.WatchAsync(
                    onChanged: () => Task.CompletedTask,
                    ct: ct,
                    onMessage: msg => Dispatcher.InvokeAsync(() => NotifyInboundMessage(msg)).Task);
                attempts = 0;
            }
            catch (Exception) when (!ct.IsCancellationRequested)
            {
                attempts++;
                var ceilingMs = Math.Min(30_000, 1_000 * (int)Math.Pow(2, Math.Min(attempts, 5)));
                var delayMs = Random.Shared.Next(ceilingMs);
                await Task.Delay(TimeSpan.FromMilliseconds(delayMs), ct)
                    .ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            }
        }
    }

    private void NotifyInboundMessage(FerryMessage m)
    {
        if (m.SenderId == _device.Id || IsActive) return;

        if (_notifyBatch.Count == 0) _notifyBatchStarted = DateTime.UtcNow;
        _notifyBatch.Add(m);

        if (DateTime.UtcNow - _notifyBatchStarted >= NotifyMaxHold)
        {
            FlushNotifyBatch();
            return;
        }

        _notifyTimer ??= new DispatcherTimer { Interval = NotifyQuietPeriod };
        if (!_notifyTimerHooked)
        {
            _notifyTimer.Tick += (_, _) => FlushNotifyBatch();
            _notifyTimerHooked = true;
        }
        _notifyTimer.Stop();
        _notifyTimer.Start();
    }

    private void FlushNotifyBatch()
    {
        _notifyTimer?.Stop();
        if (_notifyBatch.Count == 0) return;
        var batch = _notifyBatch.ToList();
        _notifyBatch.Clear();

        if (IsActive) return;

        var senders = batch.Select(x => x.DisplayName).Distinct().ToList();
        var title = senders.Count == 1 ? $"{senders[0]} on Ferry" : "Ferry";

        if (batch.Count == 1)
        {
            var only = batch[0];
            ShowInboundToast(title, only.IsText ? (only.Text ?? "") : (only.Filename ?? "sent a file"), copyable: true);
            return;
        }
        ShowInboundToast(title, SummarizeBatch(batch), copyable: false);
    }

    internal static string SummarizeBatch(IReadOnlyList<FerryMessage> batch)
    {
        var photos = batch.Count(x => x.IsImage);
        var texts = batch.Count(x => x.IsText);
        var files = batch.Count - photos - texts;

        var parts = new List<string>();
        if (photos > 0) parts.Add(photos == 1 ? "1 photo" : $"{photos} photos");
        if (files > 0) parts.Add(files == 1 ? "1 file" : $"{files} files");
        if (texts > 0) parts.Add(texts == 1 ? "1 message" : $"{texts} messages");

        return parts.Count switch
        {
            0 => $"{batch.Count} items",
            1 => parts[0],
            2 => $"{parts[0]} and {parts[1]}",
            _ => $"{string.Join(", ", parts.Take(parts.Count - 1))} and {parts[^1]}",
        };
    }

    private void ShowInboundToast(string title, string content, bool copyable)
    {
        if (!ToastRegistration.Ready)
        {
            _tray?.Notify(title, Preview(content));
            return;
        }

        try
        {
            var copyAction = copyable
                ? $@"<action content=""Copy"" arguments=""action=copy&amp;content={System.Security.SecurityElement.Escape(content)}"" activationType=""background"" />"
                : "";
            var xml = $@"
<toast launch=""action=show"">
    <visual>
        <binding template=""ToastGeneric"">
            <text>{System.Security.SecurityElement.Escape(title)}</text>
            <text>{System.Security.SecurityElement.Escape(Preview(content))}</text>
        </binding>
    </visual>
    <actions>
        {copyAction}
        <action content=""Show Ferry"" arguments=""action=show"" activationType=""foreground"" />
    </actions>
</toast>";
            var doc = new Windows.Data.Xml.Dom.XmlDocument();
            doc.LoadXml(xml);
            var toast = new Windows.UI.Notifications.ToastNotification(doc)
            {
                Tag = "inbound",
                Group = "ferry",
            };
            toast.Activated += (_, args) =>
            {
                Dispatcher.Invoke(() =>
                {
                    if (args is Windows.UI.Notifications.ToastActivatedEventArgs activatedArgs
                        && (activatedArgs.Arguments ?? "").Contains("action=copy"))
                    {
                        TrySetClipboardText(content);
                    }
                    else
                    {
                        ShowAndActivate();
                    }
                });
            };

            var notifier = Windows.UI.Notifications.ToastNotificationManager
                .CreateToastNotifier(ToastRegistration.Aumid);
            notifier.Show(toast);
        }
        catch (Exception ex)
        {
            App.Log($"Toast failed, falling back to tray balloon: {ex.Message}");
            _tray?.Notify(title, Preview(content));
        }
    }

    // ---------- Helpers & Win32 interop ----------

    private static void OpenExternalUri(Uri uri)
    {
        try
        {
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            App.Log($"open external uri failed: {ex.Message}");
        }
    }

    private static async Task CopyFileAsync(string source, string destination, CancellationToken ct)
    {
        await using var input = new FileStream(
            source, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete,
            bufferSize: 81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
        await using var output = new FileStream(
            destination, FileMode.Create, FileAccess.Write, FileShare.None,
            bufferSize: 81920, FileOptions.Asynchronous);
        await input.CopyToAsync(output, ct).ConfigureAwait(false);
    }

    private static bool TrySetClipboardText(string text)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                Clipboard.SetText(text);
                return true;
            }
            catch (ExternalException)
            {
                Thread.Sleep(60);
            }
        }
        App.Log("clipboard unwritable");
        return false;
    }

    private static bool TrySetClipboardImage(BitmapSource image)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                Clipboard.SetImage(image);
                return true;
            }
            catch (ExternalException)
            {
                Thread.Sleep(60);
            }
        }
        App.Log("clipboard image unwritable");
        return false;
    }

    private static string? TryGetClipboardText()
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try { return Clipboard.ContainsText() ? Clipboard.GetText() : null; }
            catch (ExternalException)
            {
                Thread.Sleep(60);
            }
        }
        App.Log("clipboard unreadable");
        return null;
    }

    private static string Preview(string text)
    {
        var line = text.ReplaceLineEndings(" ").Trim();
        return line.Length <= 70 ? line : line[..69] + "…";
    }

    // Clamp maximised bounds to the monitor's work area so the custom frame
    // never covers the taskbar or clips off the monitor edge.
    private IntPtr WindowProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        const int wmGetMinMaxInfo = 0x0024;
        if (msg != wmGetMinMaxInfo) return IntPtr.Zero;

        var monitor = MonitorFromWindow(hwnd, MonitorDefaultToNearest);
        if (monitor == IntPtr.Zero) return IntPtr.Zero;

        var info = new MonitorInfo { cbSize = Marshal.SizeOf<MonitorInfo>() };
        if (!GetMonitorInfo(monitor, ref info)) return IntPtr.Zero;

        var mmi = Marshal.PtrToStructure<MinMaxInfo>(lParam);
        mmi.ptMaxPosition.X = Math.Abs(info.rcWork.Left - info.rcMonitor.Left);
        mmi.ptMaxPosition.Y = Math.Abs(info.rcWork.Top - info.rcMonitor.Top);
        mmi.ptMaxSize.X = info.rcWork.Right - info.rcWork.Left;
        mmi.ptMaxSize.Y = info.rcWork.Bottom - info.rcWork.Top;

        var dpi = VisualTreeHelper.GetDpi(this);
        if (MinWidth > 0) mmi.ptMinTrackSize.X = (int)Math.Ceiling(MinWidth * dpi.DpiScaleX);
        if (MinHeight > 0) mmi.ptMinTrackSize.Y = (int)Math.Ceiling(MinHeight * dpi.DpiScaleY);

        Marshal.StructureToPtr(mmi, lParam, fDeleteOld: true);
        handled = true;
        return IntPtr.Zero;
    }

    private const uint MonitorDefaultToNearest = 0x00000002;

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MonitorInfo lpmi);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr ILCreateFromPathW(string pszPath);

    [DllImport("shell32.dll")]
    private static extern int SHOpenFolderAndSelectItems(IntPtr pidlFolder, uint cidl, IntPtr apidl, uint dwFlags);

    [DllImport("shell32.dll")]
    private static extern void ILFree(IntPtr pidl);

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public NativePoint ptReserved;
        public NativePoint ptMaxSize;
        public NativePoint ptMaxPosition;
        public NativePoint ptMinTrackSize;
        public NativePoint ptMaxTrackSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MonitorInfo
    {
        public int cbSize;
        public NativeRect rcMonitor;
        public NativeRect rcWork;
        public uint dwFlags;
    }
}
