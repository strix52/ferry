using System.Globalization;
using System.IO;
using System.Text.Json;
using System.Windows.Media;

namespace Ferry;

internal sealed record HostThemeState(string? Mode, bool Dark, string Bg);

// Saves the page's last theme and background colour so the next start paints
// the window and WebView2 in that colour before the page loads, avoiding any
// white flash.
internal static class HostPreferences
{
    internal const string DefaultDarkBg = "#0a1c15";
    internal const string DefaultLightBg = "#d5e4da";

    private sealed record StoredTheme(string? Mode, bool Dark, string? Bg);

    public static string DefaultPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Ferry",
        "host.json");

    public static string DefaultBg(bool dark) => dark ? DefaultDarkBg : DefaultLightBg;

    public static HostThemeState Load(string? path, Func<bool> detectSystemDark)
    {
        var filePath = path ?? DefaultPath;
        try
        {
            if (File.Exists(filePath))
            {
                var saved = JsonSerializer.Deserialize<StoredTheme>(File.ReadAllText(filePath));
                if (saved is not null && saved.Mode is ("system" or "light" or "dark"))
                {
                    var dark = saved.Mode switch
                    {
                        "dark" => true,
                        "light" => false,
                        _ => detectSystemDark(),
                    };
                    var bg = saved.Mode == "system" && dark != saved.Dark
                        ? DefaultBg(dark)
                        : HostBridge.IsValidHexColor(saved.Bg) ? saved.Bg! : DefaultBg(dark);
                    return new HostThemeState(saved.Mode, dark, bg);
                }
            }
        }
        catch (Exception) { /* corrupt or unreadable: fall through to system default */ }

        var systemDark = detectSystemDark();
        return new HostThemeState(null, systemDark, DefaultBg(systemDark));
    }

    public static void Save(string? path, string mode, bool dark, string bg)
    {
        var filePath = path ?? DefaultPath;
        try
        {
            var dir = Path.GetDirectoryName(filePath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(filePath, JsonSerializer.Serialize(new StoredTheme(mode, dark, bg)));
        }
        catch (IOException ex)
        {
            App.Log($"host prefs save failed: {ex.Message}");
        }
    }

    public static (byte R, byte G, byte B) ParseRgb(string hex)
    {
        if (!HostBridge.IsValidHexColor(hex)) return (0x0a, 0x1c, 0x15);
        var r = byte.Parse(hex.AsSpan(1, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        var g = byte.Parse(hex.AsSpan(3, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        var b = byte.Parse(hex.AsSpan(5, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        return (r, g, b);
    }

    public static Color ToWpfColor(string hex)
    {
        var (r, g, b) = ParseRgb(hex);
        return Color.FromRgb(r, g, b);
    }

    public static System.Drawing.Color ToDrawingColor(string hex)
    {
        var (r, g, b) = ParseRgb(hex);
        return System.Drawing.Color.FromArgb(255, r, g, b);
    }

    // Win32 COLORREF is 0x00BBGGRR.
    public static int ToColorRef(string hex)
    {
        var (r, g, b) = ParseRgb(hex);
        return r | (g << 8) | (b << 16);
    }

    // Subtle 1px window border derived from the page ground colour.
    public static int ToBorderColorRef(string hex, bool dark)
    {
        var (r, g, b) = ParseRgb(hex);
        var (tr, tg, tb) = dark ? ((byte)0xd6, (byte)0xe5, (byte)0xdc) : ((byte)0x0b, (byte)0x2a, (byte)0x1f);
        byte Mix(byte a, byte c) => (byte)(a + (c - a) * 20 / 100);
        return Mix(r, tr) | (Mix(g, tg) << 8) | (Mix(b, tb) << 16);
    }
}
