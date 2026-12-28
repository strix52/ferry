using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace Ferry;

// Desktop Window Manager chrome: dark mode, Windows 11 round corners, and
// caption/border colours matching the page background. Best-effort on older
// Windows builds where newer attributes return E_INVALIDARG.
internal static class WindowEffects
{
    private const int UseImmersiveDarkMode = 20;   // Windows 10 20H1+
    private const int WindowCornerPreference = 33; // Windows 11
    private const int BorderColor = 34;            // Windows 11
    private const int CaptionColor = 35;           // Windows 11
    private const int SystemBackdropType = 38;     // Windows 11 22H2+

    private const int CornerRound = 2;
    private const int BackdropNone = 1;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    public static void Apply(Window window, bool dark, string bgHex)
    {
        var hwnd = new WindowInteropHelper(window).Handle;
        if (hwnd == IntPtr.Zero) return;

        var darkFlag = dark ? 1 : 0;
        Set(hwnd, UseImmersiveDarkMode, ref darkFlag);

        var corner = CornerRound;
        Set(hwnd, WindowCornerPreference, ref corner);

        var caption = HostPreferences.ToColorRef(bgHex);
        Set(hwnd, CaptionColor, ref caption);

        var border = HostPreferences.ToBorderColorRef(bgHex, dark);
        Set(hwnd, BorderColor, ref border);

        var backdrop = BackdropNone;
        Set(hwnd, SystemBackdropType, ref backdrop);
    }

    private static bool Set(IntPtr hwnd, int attribute, ref int value)
    {
        try
        {
            return DwmSetWindowAttribute(hwnd, attribute, ref value, sizeof(int)) == 0;
        }
        catch (DllNotFoundException)
        {
            return false;
        }
        catch (EntryPointNotFoundException)
        {
            return false;
        }
    }
}
