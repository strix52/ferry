using System.IO;
using System.Windows;
using Ferry.Server;

namespace Ferry;

public partial class App : Application
{
    // Windows theme, as last applied. Windows (not Ferry) owns this choice;
    // WindowEffects reads it to pick the DWM caption colour, and the flag is
    // static so a window created later still gets the right chrome.
    public static bool IsDark { get; private set; }

    public static new string ThemeMode { get; private set; } = "system";

    // Raised on the UI thread after the palette has been swapped, so open
    // windows can re-apply the non-WPF parts of their chrome.
    public static event Action? ThemeChanged;

    private bool _themeApplied;

    public static void SetThemeMode(string mode)
    {
        ThemeMode = mode.ToLowerInvariant();
        if (Current is App app)
        {
            var dark = ThemeMode switch
            {
                "dark" => true,
                "light" => false,
                _ => DetectDark(),
            };
            app.ApplyTheme(dark, force: true);
        }
    }

    public static string? StartupWarning { get; private set; }
    public static bool StartInTray { get; private set; }
    internal static bool ShouldStartInTray(IEnumerable<string> args) =>
        !args.Contains("--show-window", StringComparer.OrdinalIgnoreCase);

    internal static FerryServerConfig CreateServerConfig(int port, string dataDir, string publicDir) => new()
    {
        Port = port,
        DataDir = dataDir,
        PublicDir = publicDir,
        ListenOnLan = Environment.GetEnvironmentVariable("FERRY_LOOPBACK_ONLY") != "1",
    };

    private Ferry.Server.FerryServerInstance? _server;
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

        var envPublicDir = Environment.GetEnvironmentVariable("FERRY_PUBLIC_DIR");
        string publicDir;
        if (!string.IsNullOrEmpty(envPublicDir))
        {
            publicDir = Path.GetFullPath(envPublicDir);
        }
        else
        {
            var appPublic = Path.Combine(AppContext.BaseDirectory, "public");
            var cwdPublic = Path.Combine(Directory.GetCurrentDirectory(), "public");
            publicDir = Directory.Exists(appPublic) ? appPublic : cwdPublic;
        }

        if (!Directory.Exists(publicDir))
        {
            Log($"public dir missing: {publicDir}");
            StartupWarning = $"Phone client missing: {publicDir}";
        }

        var config = CreateServerConfig(port, dataDir, publicDir);

        try
        {
            _server = Task.Run(() => Ferry.Server.FerryServerInstance.StartAsync(config)).GetAwaiter().GetResult();
            Log($"server started on port {port}");
        }
        catch (Exception ex)
        {
            Log($"server start failed: {ex.Message}");
            StartupWarning ??= $"Server start failed: {ex.Message}";
        }

        ApplyTheme(DetectDark());
        // Windows raises this off the UI thread whenever the user flips
        // light/dark (among other things), so the app follows the system live
        // instead of only at launch.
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
            // Create the HWND (and tray icon) without ever showing the window.
            new System.Windows.Interop.WindowInteropHelper(window).EnsureHandle();
            if (window.HasTrayIcon) window.StartBoot();
            else window.Show(); // Without a tray icon the window is the only exit path.
        }
        else
        {
            window.Show();
        }
        _instance.OnShowRequested(() => Dispatcher.BeginInvoke(window.ShowAndActivate));
    }

    public bool TryGetLocalFilePath(int messageId, out string path)
    {
        path = "";
        var database = _server?.Database;
        if (database is null) return false;

        var row = database.GetMessage(messageId);
        return row is { Kind: "file", Deleted: false }
            && FerryPaths.TryResolveStoredFile(database.FilesDir, row.StoredName, out path);
    }

    protected override void OnExit(ExitEventArgs e)
    {
        // A launch from here on waits for the port instead of signalling a
        // window that is about to disappear.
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

        // SystemEvents holds the handler in a static list on a background
        // thread; leaving it hooked keeps the app object alive past shutdown.
        Microsoft.Win32.SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
        _instance?.Dispose();
        base.OnExit(e);
    }

    private void OnUserPreferenceChanged(object sender, Microsoft.Win32.UserPreferenceChangedEventArgs e)
    {
        if (e.Category != Microsoft.Win32.UserPreferenceCategory.General) return;
        if (ThemeMode == "system")
        {
            Dispatcher.BeginInvoke(() => ApplyTheme(DetectDark()));
        }
    }

    // Reads Settings > Personalization > Colors. A missing key (fresh
    // profiles, some RDP sessions) falls back to light.
    private static bool DetectDark()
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

    public void ApplyTheme(bool dark, bool force = false)
    {
        if (!force && _themeApplied && dark == IsDark) return;
        try
        {
            var dict = new ResourceDictionary
            {
                Source = new Uri(dark ? "Themes/Dark.xaml" : "Themes/Light.xaml", UriKind.Relative),
            };
            // Replace the palette in place. Clearing the collection would take
            // the control library with it and leave every control unstyled.
            if (Resources.MergedDictionaries.Count > 0) Resources.MergedDictionaries[0] = dict;
            else Resources.MergedDictionaries.Add(dict);
            IsDark = dark;
            _themeApplied = true;
            Log(dark ? "theme dark" : "theme light");
            ThemeChanged?.Invoke();
        }
        catch (Exception ex) { Log($"theme apply failed: {ex.Message}"); }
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
