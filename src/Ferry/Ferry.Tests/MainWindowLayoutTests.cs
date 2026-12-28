using System.IO;
using System.Windows;
using System.Windows.Controls;
using Xunit;

namespace Ferry.Tests;

public sealed class MainWindowLayoutTests
{
    [Fact]
    public void MainWindow_AllowsNarrow420WidthAndUses5PxFrameStrip()
    {
        var root = Path.Combine(Path.GetTempPath(), "ferry-layout-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            WpfTestHarness.RunInSta(() =>
            {
                var options = new MainWindowLaunchOptions
                {
                    Device = new DeviceIdentity("layout-test", "Laptop"),
                    DevicePath = Path.Combine(root, "device.json"),
                    HostPreferencesPath = Path.Combine(root, "host.json"),
                    WebViewUserDataFolder = Path.Combine(root, "webview"),
                    BaseAddress = "http://127.0.0.1:8941",
                    PublicDir = root,
                    SessionFilesRoot = Path.Combine(root, "sessions"),
                    ServerFailed = false,
                    EnableTrayAndHotkeys = false,
                    EnableAutoBoot = false,
                    EnableChromeEffects = false,
                };

                var window = new MainWindow(options) { Width = 420, Height = 720 };
                try
                {
                    Assert.True(window.MinWidth <= 420, $"MinWidth {window.MinWidth} blocks 420px narrow mode.");
                    Assert.Equal(420, window.Width);
                    var border = Assert.IsType<Border>(window.FindName("FrameBorder"));
                    Assert.Equal(new Thickness(5), border.Padding);
                }
                finally
                {
                    window.Close();
                }
            });
        }
        finally
        {
            try { Directory.Delete(root, recursive: true); } catch { }
        }
    }
}
