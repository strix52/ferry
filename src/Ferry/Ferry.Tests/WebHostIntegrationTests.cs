using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using Ferry;
using Ferry.Server;
using Xunit;
using Xunit.Abstractions;

namespace Ferry.Tests;

public sealed class WebHostIntegrationTests(ITestOutputHelper output)
{
    private const string TestPageHtml = """
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Ferry Test</title></head>
<body style="background:#0a1c15;color:#d6e5dc">
<script>
window.__bootHost = window.__ferryHost || null;
window.__events = [];
window.__replies = {};
window.__stateToken = 'alive-' + Math.random().toString(36).slice(2);
window.__nextId = 1;
const pending = new Map();

if (window.chrome && window.chrome.webview) {
  window.chrome.webview.addEventListener('message', e => {
    const m = e.data;
    if (m && m.ev) {
      window.__events.push(m);
      return;
    }
    if (m && Object.prototype.hasOwnProperty.call(m, 're')) {
      window.__replies[m.re] = m;
      const fn = pending.get(m.re);
      if (fn) { pending.delete(m.re); fn(m); }
    }
  });
}

window.__call = (op, args) => new Promise((resolve, reject) => {
  const id = window.__nextId++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error('timeout')); }, 5000);
  pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
  window.chrome.webview.postMessage({ id, op, args: args || {} });
});

if (window.chrome && window.chrome.webview) {
  window.__readyPromise = window.__call('ready', {});
}
</script>
</body>
</html>
""";

    private static int GetFreeLoopbackPort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    private static MainWindow CreateOffScreenWindow(MainWindowLaunchOptions options) => new(options)
    {
        WindowStartupLocation = WindowStartupLocation.Manual,
        Left = -32000,
        Top = -32000,
        Width = 960,
        Height = 680,
        ShowInTaskbar = false,
        ShowActivated = false,
    };

    private static async Task WaitUntilAsync(Func<bool> condition, int timeoutMs = 15_000)
    {
        var sw = Stopwatch.StartNew();
        while (!condition())
        {
            if (sw.ElapsedMilliseconds > timeoutMs)
                throw new TimeoutException($"Condition was not met within {timeoutMs} ms.");
            await Task.Delay(25);
        }
    }

    private static async Task WaitUntilAsync(Func<Task<bool>> condition, int timeoutMs = 15_000)
    {
        var sw = Stopwatch.StartNew();
        while (!await condition())
        {
            if (sw.ElapsedMilliseconds > timeoutMs)
                throw new TimeoutException($"Condition was not met within {timeoutMs} ms.");
            await Task.Delay(25);
        }
    }

    private static (long FerryMb, long WebViewMb, int WebViewCount) MeasureMemoryMb(IEnumerable<int> webViewPids)
    {
        using var self = Process.GetCurrentProcess();
        self.Refresh();
        var ferryBytes = self.WorkingSet64;

        long wvBytes = 0;
        var wvCount = 0;
        foreach (var pid in webViewPids.Distinct())
        {
            try
            {
                using var proc = Process.GetProcessById(pid);
                if (!proc.HasExited)
                {
                    wvBytes += proc.WorkingSet64;
                    wvCount++;
                }
            }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
        }

        return (ferryBytes / (1024 * 1024), wvBytes / (1024 * 1024), wvCount);
    }

    [Fact]
    public void OffScreenWebView2_FullLifecycleInjectOpsOriginGuardSuspendDisposeRecreate()
    {
        Assert.True(WebHost.IsRuntimeAvailable(), "WebView2 Runtime must be installed to run integration checks.");

        var root = Path.Combine(Path.GetTempPath(), "ferry-wv2-test-" + Guid.NewGuid().ToString("N"));
        var dataDir = Path.Combine(root, "data");
        var publicDir = Path.Combine(root, "public");
        var webViewDir = Path.Combine(root, "webview");
        var devicePath = Path.Combine(root, "device.json");
        var prefsPath = Path.Combine(root, "host.json");
        var sessionsDir = Path.Combine(root, "sessions");
        Directory.CreateDirectory(dataDir);
        Directory.CreateDirectory(publicDir);
        File.WriteAllText(Path.Combine(publicDir, "index.html"), TestPageHtml);

        var port = GetFreeLoopbackPort();
        var otherPort = GetFreeLoopbackPort();
        var baseAddress = $"http://127.0.0.1:{port}";

        try
        {
            WpfTestHarness.RunInStaAsync(async () =>
            {
                await using var server = await FerryServerInstance.StartAsync(new FerryServerConfig
                {
                    Port = port,
                    ListenOnLan = false,
                    DataDir = dataDir,
                    PublicDir = publicDir,
                });

                var options = new MainWindowLaunchOptions
                {
                    Device = new DeviceIdentity("test-laptop-id", "Test Laptop"),
                    DevicePath = devicePath,
                    HostPreferencesPath = prefsPath,
                    WebViewUserDataFolder = webViewDir,
                    BaseAddress = baseAddress,
                    PublicDir = publicDir,
                    SessionFilesRoot = sessionsDir,
                    ServerFailed = false,
                    EnableTrayAndHotkeys = false,
                    EnableAutoBoot = false,
                    EnableChromeEffects = false,
                    SuspendDelay = TimeSpan.FromMilliseconds(350),
                    // Long enough to see the suspended state first; suspending can take over a second.
                    DisposeDelay = TimeSpan.FromSeconds(5),
                };

                var window = CreateOffScreenWindow(options);
                var readyCount = 0;
                window.WebHost.PageReady += () => readyCount++;

                try
                {
                    // 1. Tray start path: HWND exists, WebView2 is NOT created.
                    new WindowInteropHelper(window).EnsureHandle();
                    Assert.False(window.WebHost.IsWebViewCreated);
                    Assert.Equal(WebHostState.None, window.WebHost.State);

                    // 2. Cold show -> ready.
                    var coldSw = Stopwatch.StartNew();
                    window.Show();
                    await WaitUntilAsync(() => readyCount >= 1);
                    coldSw.Stop();
                    var coldMs = coldSw.ElapsedMilliseconds;

                    // Verify WebView2 viewport bounds synced on cold reveal without needing a resize.
                    var innerW = int.Parse((await window.WebHost.ExecuteScriptForTestingAsync("window.innerWidth"))!);
                    var innerH = int.Parse((await window.WebHost.ExecuteScriptForTestingAsync("window.innerHeight"))!);
                    var expectedW = (int)Math.Round(window.ActualWidth - 10);
                    var expectedH = (int)Math.Round(window.ActualHeight - 10);
                    Assert.InRange(innerW, expectedW - 4, expectedW + 4);
                    Assert.InRange(innerH, expectedH - 4, expectedH + 4);

                    // Verify __ferryHost injected before any page script ran.
                    var bootHostJson = await window.WebHost.ExecuteScriptForTestingAsync("JSON.stringify(window.__bootHost)");
                    var bootHostStr = JsonSerializer.Deserialize<string>(bootHostJson!);
                    Assert.NotNull(bootHostStr);
                    using (var doc = JsonDocument.Parse(bootHostStr!))
                    {
                        Assert.Equal(1, doc.RootElement.GetProperty("v").GetInt32());
                        Assert.Equal("test-laptop-id", doc.RootElement.GetProperty("device").GetProperty("id").GetString());
                        Assert.Equal("Test Laptop", doc.RootElement.GetProperty("device").GetProperty("name").GetString());
                        Assert.Equal(App.VersionString, doc.RootElement.GetProperty("version").GetString());
                        Assert.False(doc.RootElement.GetProperty("serverFailed").GetBoolean());
                    }

                    // 3. Op round trips: theme, rename, unknown op, bad link.
                    await window.WebHost.ExecuteScriptForTestingAsync(
                        """
                        window.__opTest = (async () => {
                          const rTheme = await window.__call('theme', { mode: 'light', dark: false, bg: '#d5e4da' });
                          const rRename = await window.__call('rename', { name: 'Renamed Laptop' });
                          const rUnknown = await window.__call('bogus', {});
                          const rBadLink = await window.__call('link', { url: 'javascript:alert(1)' });
                          window.__opResult = { rTheme, rRename, rUnknown, rBadLink };
                        })();
                        """);
                    await WaitUntilAsync(async () =>
                        await window.WebHost.ExecuteScriptForTestingAsync("Boolean(window.__opResult)") == "true");
                    var opResRaw = await window.WebHost.ExecuteScriptForTestingAsync("JSON.stringify(window.__opResult)");
                    var opResStr = JsonSerializer.Deserialize<string>(opResRaw!);
                    using (var doc = JsonDocument.Parse(opResStr!))
                    {
                        Assert.True(doc.RootElement.GetProperty("rTheme").GetProperty("ok").GetBoolean());
                        Assert.True(doc.RootElement.GetProperty("rRename").GetProperty("ok").GetBoolean());
                        Assert.False(doc.RootElement.GetProperty("rUnknown").GetProperty("ok").GetBoolean());
                        Assert.False(doc.RootElement.GetProperty("rBadLink").GetProperty("ok").GetBoolean());
                    }
                    // Verify persistence wrote only to temp paths.
                    Assert.True(File.Exists(devicePath));
                    Assert.Contains("Renamed Laptop", File.ReadAllText(devicePath));
                    Assert.True(File.Exists(prefsPath));
                    Assert.Contains("#d5e4da", File.ReadAllText(prefsPath));

                    // 4. Wrong origin navigation is cancelled.
                    var blockedBefore = window.WebHost.BlockedNavigations;
                    await window.WebHost.ExecuteScriptForTestingAsync($"window.location.href = 'http://127.0.0.1:{otherPort}/evil';");
                    await WaitUntilAsync(() => window.WebHost.BlockedNavigations > blockedBefore);
                    var currentOrigin = JsonSerializer.Deserialize<string>(
                        (await window.WebHost.ExecuteScriptForTestingAsync("window.location.origin"))!);
                    Assert.Equal(baseAddress, currentOrigin);

                    // Remember JS state token to confirm resume keeps page alive.
                    var tokenBeforeSuspend = JsonSerializer.Deserialize<string>(
                        (await window.WebHost.ExecuteScriptForTestingAsync("window.__stateToken"))!);

                    var openPids = window.WebHost.GetWebViewProcessIds();
                    var memOpen = MeasureMemoryMb(openPids);

                    // 5. Busy flag prevents suspend while hidden.
                    await window.WebHost.ExecuteScriptForTestingAsync("window.__call('busy', { on: true });");
                    await WaitUntilAsync(() => window.WebHost.IsBusy);
                    window.Hide();
                    await Task.Delay(550);
                    Assert.Equal(WebHostState.Active, window.WebHost.State);

                    // Clearing busy lets suspend timer fire.
                    await window.WebHost.ExecuteScriptForTestingAsync("window.__call('busy', { on: false });");
                    await WaitUntilAsync(() => window.WebHost.State == WebHostState.Suspended);
                    Assert.True(window.WebHost.IsSuspended);

                    var memSuspended = MeasureMemoryMb(window.WebHost.GetWebViewProcessIds());

                    // 6. Warm show -> resume + round trip.
                    var warmSw = Stopwatch.StartNew();
                    window.Show();
                    await WaitUntilAsync(() => window.WebHost.State == WebHostState.Active);
                    await window.WebHost.ExecuteScriptForTestingAsync(
                        "window.__warmDone = false; window.__call('ready', {}).then(() => { window.__warmDone = true; });");
                    await WaitUntilAsync(() => readyCount >= 2);
                    warmSw.Stop();
                    var warmMs = warmSw.ElapsedMilliseconds;

                    var tokenAfterResume = JsonSerializer.Deserialize<string>(
                        (await window.WebHost.ExecuteScriptForTestingAsync("window.__stateToken"))!);
                    Assert.Equal(tokenBeforeSuspend, tokenAfterResume);

                    // 7. Hide -> dispose after timeout.
                    var pidsBeforeDispose = window.WebHost.GetWebViewProcessIds();
                    window.Hide();
                    await WaitUntilAsync(() => window.WebHost.State == WebHostState.None && !window.WebHost.IsWebViewCreated);

                    // Wait for WebView2 browser processes to exit so disposed memory reflects reality.
                    await WaitUntilAsync(() => MeasureMemoryMb(pidsBeforeDispose).WebViewCount == 0, timeoutMs: 25_000);
                    var memDisposed = MeasureMemoryMb(pidsBeforeDispose);

                    // 8. Show -> recreate from disposed.
                    var recreateSw = Stopwatch.StartNew();
                    window.Show();
                    await WaitUntilAsync(() => readyCount >= 3);
                    recreateSw.Stop();
                    var recreateMs = recreateSw.ElapsedMilliseconds;

                    var recreatedHostJson = await window.WebHost.ExecuteScriptForTestingAsync("JSON.stringify(window.__bootHost)");
                    var recreatedHostStr = JsonSerializer.Deserialize<string>(recreatedHostJson!);
                    using (var doc = JsonDocument.Parse(recreatedHostStr!))
                    {
                        Assert.Equal("Renamed Laptop", doc.RootElement.GetProperty("device").GetProperty("name").GetString());
                        Assert.Equal("light", doc.RootElement.GetProperty("theme").GetString());
                    }

                    output.WriteLine($"Show->ready cold:     {coldMs} ms");
                    output.WriteLine($"Show->ready warm:     {warmMs} ms (resume from suspended)");
                    output.WriteLine($"Show->ready recreate: {recreateMs} ms (after dispose)");
                    output.WriteLine($"Memory open:      Ferry={memOpen.FerryMb} MB, WebView2={memOpen.WebViewMb} MB ({memOpen.WebViewCount} procs), total={memOpen.FerryMb + memOpen.WebViewMb} MB");
                    output.WriteLine($"Memory suspended: Ferry={memSuspended.FerryMb} MB, WebView2={memSuspended.WebViewMb} MB ({memSuspended.WebViewCount} procs), total={memSuspended.FerryMb + memSuspended.WebViewMb} MB");
                    output.WriteLine($"Memory disposed:  Ferry={memDisposed.FerryMb} MB, WebView2={memDisposed.WebViewMb} MB ({memDisposed.WebViewCount} procs), total={memDisposed.FerryMb + memDisposed.WebViewMb} MB");
                }
                finally
                {
                    window.Close();
                }

                await server.StopAsync();
            }, timeoutMs: 45_000);
        }
        finally
        {
            TryDeleteDir(root);
        }
    }

    [Fact]
    public void OffScreenWebView2_ServerFailedMode_LoadsVirtualHostAndRecoversOnRestart()
    {
        Assert.True(WebHost.IsRuntimeAvailable());

        var root = Path.Combine(Path.GetTempPath(), "ferry-wv2-fail-test-" + Guid.NewGuid().ToString("N"));
        var dataDir = Path.Combine(root, "data");
        var publicDir = Path.Combine(root, "public");
        var webViewDir = Path.Combine(root, "webview");
        Directory.CreateDirectory(dataDir);
        Directory.CreateDirectory(publicDir);
        File.WriteAllText(Path.Combine(publicDir, "index.html"), TestPageHtml);

        var port = GetFreeLoopbackPort();
        var baseAddress = $"http://127.0.0.1:{port}";
        FerryServerInstance? startedServer = null;

        try
        {
            WpfTestHarness.RunInStaAsync(async () =>
            {
                var options = new MainWindowLaunchOptions
                {
                    Device = new DeviceIdentity("fail-laptop", "Laptop"),
                    DevicePath = Path.Combine(root, "device.json"),
                    HostPreferencesPath = Path.Combine(root, "host.json"),
                    WebViewUserDataFolder = webViewDir,
                    BaseAddress = baseAddress,
                    PublicDir = publicDir,
                    SessionFilesRoot = Path.Combine(root, "sessions"),
                    ServerFailed = true,
                    RestartServerAsync = async () =>
                    {
                        startedServer = await FerryServerInstance.StartAsync(new FerryServerConfig
                        {
                            Port = port,
                            ListenOnLan = false,
                            DataDir = dataDir,
                            PublicDir = publicDir,
                        });
                        return true;
                    },
                    EnableTrayAndHotkeys = false,
                    EnableAutoBoot = false,
                    EnableChromeEffects = false,
                };

                var window = CreateOffScreenWindow(options);
                var readyCount = 0;
                window.WebHost.PageReady += () => readyCount++;

                try
                {
                    window.Show();
                    await WaitUntilAsync(() => readyCount >= 1);

                    // Loaded from https://ferry.invalid with serverFailed:true.
                    var origin1 = JsonSerializer.Deserialize<string>(
                        (await window.WebHost.ExecuteScriptForTestingAsync("window.location.origin"))!);
                    Assert.Equal("https://ferry.invalid", origin1);

                    var host1 = JsonSerializer.Deserialize<string>(
                        (await window.WebHost.ExecuteScriptForTestingAsync("JSON.stringify(window.__bootHost)"))!);
                    using (var doc = JsonDocument.Parse(host1!))
                        Assert.True(doc.RootElement.GetProperty("serverFailed").GetBoolean());

                    // Page invokes restart -> host starts server and navigates to real loopback address.
                    await window.WebHost.ExecuteScriptForTestingAsync("window.__call('restart', {});");
                    await WaitUntilAsync(() => readyCount >= 2);

                    var origin2 = JsonSerializer.Deserialize<string>(
                        (await window.WebHost.ExecuteScriptForTestingAsync("window.location.origin"))!);
                    Assert.Equal(baseAddress, origin2);
                    Assert.Equal(baseAddress, window.WebHost.AllowedOrigin);

                    var host2 = JsonSerializer.Deserialize<string>(
                        (await window.WebHost.ExecuteScriptForTestingAsync("JSON.stringify(window.__bootHost)"))!);
                    using (var doc = JsonDocument.Parse(host2!))
                        Assert.False(doc.RootElement.GetProperty("serverFailed").GetBoolean());
                }
                finally
                {
                    window.Close();
                    if (startedServer is not null)
                    {
                        await startedServer.StopAsync();
                        await startedServer.DisposeAsync();
                    }
                }
            }, timeoutMs: 45_000);
        }
        finally
        {
            TryDeleteDir(root);
        }
    }

    private static void TryDeleteDir(string path)
    {
        for (var i = 0; i < 5; i++)
        {
            try
            {
                if (Directory.Exists(path)) Directory.Delete(path, recursive: true);
                return;
            }
            catch (IOException) { System.Threading.Thread.Sleep(200); }
            catch (UnauthorizedAccessException) { System.Threading.Thread.Sleep(200); }
        }
    }
}
