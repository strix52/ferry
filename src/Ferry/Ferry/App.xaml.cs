using System.IO;
using System.Reflection;
using System.Windows;
using Ferry.Server;

namespace Ferry;

public partial class App : Application
{
    public static bool IsDark { get; private set; }
    public static new string ThemeMode { get; private set; } = "system";
    public static string? SavedThemeMode { get; private set; }
    public static string ThemeBg { get; private set; } = HostPreferences.DefaultDarkBg;

    public static event Action? ThemeChanged;

    public static string VersionString { get; } = ResolveVersion();
    public static string? StartupWarning { get; private set; }
    public static bool StartInTray { get; private set; }
    public static bool ServerFailed { get; private set; }
    public static string PublicDir { get; private set; } = "";

    internal static bool ShouldStartInTray(IEnumerable<string> args) =>
        !args.Contains("--show-window", StringComparer.OrdinalIgnoreCase);

    internal static FerryServerConfig CreateServerConfig(int port, string dataDir, string publicDir) => new()
    {
        Port = port,
        DataDir = dataDir,
        PublicDir = publicDir,
        ListenOnLan = Environment.GetEnvironmentVariable("FERRY_LOOPBACK_ONLY") != "1",
    };

    private FerryServerInstance? _server;
    private FerryServerConfig? _serverConfig;
    private SingleInstance? _instance;

    protected override void OnStartup(StartupEventArgs e)
    {
        Log("startup");
        StartInTray = ShouldStartInTray(e.Args);
        Log(StartInTray ? "startup in tray" : "startup window");
        FerryEndpoint.ResolveFromEnvironment();

        var port = FerryEndpoint.Port;
        // Before anything that touches the port, the data or the tray.
        _instance = SingleInstance.Acquire(port, showWindow: !StartInTray);
        if (_instance is null)
        {
            Log($"already running on port {port}");
            Shutdown();
            return;
        }
        _ = Task.Run(() => SessionFiles.RemoveOldSessions(SessionFiles.DefaultRoot));

        var dataDir = FerryPaths.ResolveDataDirectory();
        PublicDir = ResolvePublicDirectory();
        if (!Directory.Exists(PublicDir))
        {
            Log($"public dir missing: {PublicDir}");
            StartupWarning = $"Phone client missing: {PublicDir}";
        }

        _serverConfig = CreateServerConfig(port, dataDir, PublicDir);

        try
        {
            _server = Task.Run(() => FerryServerInstance.StartAsync(_serverConfig)).GetAwaiter().GetResult();
            ServerFailed = false;
            Log($"server started on port {port}");
        }
        catch (Exception ex)
        {
            ServerFailed = true;
            Log($"server start failed: {ex.Message}");
            StartupWarning ??= $"Server start failed: {ex.Message}";
        }

        var prefs = HostPreferences.Load(null, DetectDark);
        ApplyThemeState(prefs.Mode, prefs.Dark, prefs.Bg);

        Microsoft.Win32.SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;
        DispatcherUnhandledException += (_, args) =>
        {
            Log($"UI-thread: {args.Exception}");
            args.Handled = true;
        };
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
            Log($"fatal: {args.ExceptionObject}");
        TaskScheduler.UnobservedTaskException += (_, args) =>
        {
            Log($"unobserved-task: {args.Exception}");
            args.SetObserved();
        };

        base.OnStartup(e);
        var window = new MainWindow();
        MainWindow = window;
        if (StartInTray)
        {
            // Create the HWND (and tray icon) without ever showing the window
            // or creating the WebView2 control.
            new System.Windows.Interop.WindowInteropHelper(window).EnsureHandle();
            if (window.HasTrayIcon) window.StartBoot();
            else window.Show(); // Without a tray icon the window is the only exit path.
        }
        else
        {
            window.Show();
        }
        _instance.OnShowRequested(() => Dispatcher.BeginInvoke(() => window.ShowAndActivate()));
    }

    public async Task<bool> TryRestartServerAsync()
    {
        if (_server is not null)
        {
            ServerFailed = false;
            return true;
        }
        if (_serverConfig is null) return false;

        try
        {
            _server = await Task.Run(() => FerryServerInstance.StartAsync(_serverConfig));
            ServerFailed = false;
            StartupWarning = null;
            Log($"server restarted on port {_serverConfig.Port}");
            return true;
        }
        catch (Exception ex)
        {
            ServerFailed = true;
            Log($"server restart failed: {ex.Message}");
            return false;
        }
    }

    public bool TryGetLocalFilePath(int messageId, out string path) =>
        TryGetLocalFile(messageId, out path, out _);

    internal bool TryGetLocalFile(int messageId, out string path, out string? filename)
    {
        path = "";
        filename = null;
        var database = _server?.Database;
        if (database is null) return false;

        var row = database.GetMessage(messageId);
        if (row is not { Kind: "file", Deleted: false }) return false;
        if (!FerryPaths.TryResolveStoredFile(database.FilesDir, row.StoredName, out path)) return false;

        filename = row.Filename;
        return true;
    }

    internal static void SetHostTheme(string mode, bool dark, string bg)
    {
        ApplyThemeState(mode, dark, bg);
    }

    internal static bool DetectDark()
    {
        try
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            if (key?.GetValue("AppsUseLightTheme") is int v) return v == 0;
        }
        catch (Exception ex) { Log($"theme detect failed: {ex.Message}"); }
        return false;
    }

    private static void ApplyThemeState(string? savedMode, bool dark, string bg)
    {
        SavedThemeMode = savedMode;
        ThemeMode = (savedMode ?? "system").ToLowerInvariant();
        IsDark = dark;
        ThemeBg = bg;
        ThemeChanged?.Invoke();
    }

    private void OnUserPreferenceChanged(object sender, Microsoft.Win32.UserPreferenceChangedEventArgs e)
    {
        if (e.Category != Microsoft.Win32.UserPreferenceCategory.General) return;
        if (ThemeMode == "system")
        {
            Dispatcher.BeginInvoke(() =>
            {
                var dark = DetectDark();
                if (dark != IsDark)
                    ApplyThemeState(SavedThemeMode, dark, HostPreferences.DefaultBg(dark));
            });
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _instance?.StopListening();
        if (_server != null)
        {
            try
            {
                Task.Run(async () =>
                {
                    await _server.StopAsync();
                    await _server.DisposeAsync();
                }).GetAwaiter().GetResult();
                Log("server stopped");
            }
            catch (Exception ex)
            {
                Log($"server stop failed: {ex.Message}");
            }
        }

        Microsoft.Win32.SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
        _instance?.Dispose();
        base.OnExit(e);
    }

    private static string ResolvePublicDirectory()
    {
        var envPublicDir = Environment.GetEnvironmentVariable("FERRY_PUBLIC_DIR");
        if (!string.IsNullOrEmpty(envPublicDir))
            return Path.GetFullPath(envPublicDir);

        var appPublic = Path.Combine(AppContext.BaseDirectory, "public");
        var cwdPublic = Path.Combine(Directory.GetCurrentDirectory(), "public");
        return Directory.Exists(appPublic) ? appPublic : cwdPublic;
    }

    private static string ResolveVersion()
    {
        var info = Assembly.GetExecutingAssembly()
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        if (!string.IsNullOrWhiteSpace(info))
        {
            var plus = info.IndexOf('+');
            return plus > 0 ? info[..plus] : info;
        }
        var ver = Assembly.GetExecutingAssembly().GetName().Version;
        return ver is null ? "0.17.0" : $"{ver.Major}.{ver.Minor}.{ver.Build}";
    }

    public static void Log(string message)
    {
        try
        {
            File.AppendAllText(
                Path.Combine(Path.GetTempPath(), "ferry-wpf.log"),
                $"{DateTimeOffset.Now:HH:mm:ss} {message}{Environment.NewLine}");
        }
        catch { /* logging must never crash the app */ }
    }
}
