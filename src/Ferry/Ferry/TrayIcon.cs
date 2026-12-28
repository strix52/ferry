using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace Ferry;

// The notification-area icon. WPF has no tray control, so this is the one place
// Ferry reaches into Windows Forms; nothing else in the app touches it.
//
// Ok says whether the icon actually made it into the tray. MainWindow reads it
// before deciding to hide on close: with no tray icon, hiding would leave the
// user no way back to the window and no way to quit.
internal sealed class TrayIcon : IDisposable
{
    private readonly NotifyIcon? _icon;
    private Icon? _mark;
    private bool _disposed;

    public bool Ok => _icon is not null;

    public TrayIcon(string tooltip, Action onShow, Action onConnectPhone, Action onSendClipboard, Action onExit)
    {
        try
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add("Show Ferry", null, (_, _) => onShow());
            menu.Items.Add("Connect phone", null, (_, _) => onConnectPhone());
            menu.Items.Add("Send clipboard", null, (_, _) => onSendClipboard());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Exit", null, (_, _) => onExit());

            _icon = new NotifyIcon
            {
                Icon = _mark = LoadIcon(),
                Text = tooltip,
                ContextMenuStrip = menu,
                Visible = true,
            };
            menu.Renderer = new FerryMenuRenderer();
            _icon.DoubleClick += (_, _) => onShow();
            Microsoft.Win32.SystemEvents.UserPreferenceChanged += OnPreferenceChanged;
        }
        catch (Exception ex)
        {
            // A missing icon or a shell that refuses the notification area is
            // not worth taking the app down for.
            App.Log($"tray icon failed: {ex.Message}");
            _icon = null;
        }
    }

    // The taskbar has its own light or dark setting, apart from the one for
    // apps, so the mark follows that and not Ferry's theme.
    private static bool TaskbarIsLight()
    {
        try
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            return key?.GetValue("SystemUsesLightTheme") is 1;
        }
        catch (Exception) { return false; }
    }

    private void OnPreferenceChanged(object sender, Microsoft.Win32.UserPreferenceChangedEventArgs e)
    {
        if (_icon is null || _disposed || e.Category != Microsoft.Win32.UserPreferenceCategory.General) return;
        var previous = _mark;
        _icon.Icon = _mark = LoadIcon();
        previous?.Dispose();
    }

    internal static Stream? OpenMark(bool lightTaskbar) =>
        typeof(TrayIcon).Assembly.GetManifestResourceStream(lightTaskbar ? "tray-light.ico" : "tray-dark.ico");

    private static Icon LoadIcon()
    {
        using var mark = OpenMark(TaskbarIsLight());
        if (mark is not null) return new Icon(mark, SystemInformation.SmallIconSize);
        var path = Environment.ProcessPath;
        if (path is not null && Icon.ExtractAssociatedIcon(path) is { } icon) return icon;
        return SystemIcons.Application;
    }

    // Windows may silently drop these when focus assist is on; they are a
    // courtesy, never the only feedback for an action.
    public void Notify(string title, string message)
    {
        if (_icon is null) return;
        try
        {
            _icon.BalloonTipTitle = title;
            _icon.BalloonTipText = message;
            _icon.ShowBalloonTip(3000);
        }
        catch (Exception ex) { App.Log($"tray balloon failed: {ex.Message}"); }
    }

    // Colours match the v3 page palette and read App.IsDark at paint time so
    // the tray menu follows theme changes automatically.
    private static Color Pick(string darkHex, string lightHex) =>
        ColorTranslator.FromHtml(App.IsDark ? darkHex : lightHex);

    private sealed class FerryMenuColors : ProfessionalColorTable
    {
        public FerryMenuColors() => UseSystemColors = false;

        public override Color ToolStripDropDownBackground => Pick("#1a3429", "#eef5f0");
        public override Color MenuBorder => Pick("#355246", "#b6cabd");

        public override Color ImageMarginGradientBegin => Pick("#1a3429", "#eef5f0");
        public override Color ImageMarginGradientMiddle => Pick("#1a3429", "#eef5f0");
        public override Color ImageMarginGradientEnd => Pick("#1a3429", "#eef5f0");

        public override Color MenuItemSelected => Pick("#27493a", "#d5e4da");
        public override Color MenuItemSelectedGradientBegin => Pick("#27493a", "#d5e4da");
        public override Color MenuItemSelectedGradientEnd => Pick("#27493a", "#d5e4da");
        public override Color MenuItemBorder => Pick("#27493a", "#d5e4da");

        public override Color SeparatorDark => Pick("#2e4b3f", "#c0d2c6");
        public override Color SeparatorLight => Pick("#2e4b3f", "#c0d2c6");
    }

    private sealed class FerryMenuRenderer : ToolStripProfessionalRenderer
    {
        public FerryMenuRenderer() : base(new FerryMenuColors()) { }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            e.TextColor = e.Item?.Enabled == false
                ? Pick("#97b5a5", "#3a584b")
                : Pick("#d6e5dc", "#0b2a1f");
            base.OnRenderItemText(e);
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        // Without the explicit Visible = false the icon lingers in the tray
        // until the user waves the mouse over it.
        if (_icon is not null)
        {
            Microsoft.Win32.SystemEvents.UserPreferenceChanged -= OnPreferenceChanged;
            _icon.Visible = false;
            _icon.Dispose();
            _mark?.Dispose();
        }
    }
}
