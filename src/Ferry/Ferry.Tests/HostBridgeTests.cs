using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;
using Ferry;
using Xunit;

namespace Ferry.Tests;

public sealed class HostBridgeTests
{
    private const string OwnOrigin = "http://127.0.0.1:18787";
    private const string OwnPage = "http://127.0.0.1:18787/";

    private sealed class FakeHostActions : IHostActions
    {
        public List<string> Calls { get; } = [];
        public bool SaveAsReturnsSaved { get; set; } = true;
        public Exception? ThrowOnNext { get; set; }

        private void CheckThrow()
        {
            if (ThrowOnNext is not null)
            {
                var ex = ThrowOnNext;
                ThrowOnNext = null;
                throw ex;
            }
        }

        public Task OpenFileAsync(int messageId) { CheckThrow(); Calls.Add($"open:{messageId}"); return Task.CompletedTask; }
        public Task ShowInFolderAsync(int messageId) { CheckThrow(); Calls.Add($"folder:{messageId}"); return Task.CompletedTask; }
        public Task<bool> SaveAsAsync(int messageId) { CheckThrow(); Calls.Add($"saveas:{messageId}"); return Task.FromResult(SaveAsReturnsSaved); }
        public Task CopyPathAsync(int messageId) { CheckThrow(); Calls.Add($"path:{messageId}"); return Task.CompletedTask; }
        public Task CopyImageAsync(int messageId) { CheckThrow(); Calls.Add($"copyimage:{messageId}"); return Task.CompletedTask; }
        public Task CopyTextAsync(string text) { CheckThrow(); Calls.Add($"copy:{text}"); return Task.CompletedTask; }
        public Task OpenLinkAsync(Uri uri) { CheckThrow(); Calls.Add($"link:{uri.AbsoluteUri}"); return Task.CompletedTask; }
        public Task WindowActionAsync(string action) { CheckThrow(); Calls.Add($"window:{action}"); return Task.CompletedTask; }
        public Task ApplyThemeAsync(string mode, bool dark, string bg) { CheckThrow(); Calls.Add($"theme:{mode}:{dark}:{bg}"); return Task.CompletedTask; }
        public Task RenameDeviceAsync(string name) { CheckThrow(); Calls.Add($"rename:{name}"); return Task.CompletedTask; }
        public Task SetBusyAsync(bool on) { CheckThrow(); Calls.Add($"busy:{on}"); return Task.CompletedTask; }
        public Task RestartServerAsync() { CheckThrow(); Calls.Add("restart"); return Task.CompletedTask; }
        public Task NotifyReadyAsync() { CheckThrow(); Calls.Add("ready"); return Task.CompletedTask; }
    }

    private static JsonElement Parse(string? json)
    {
        Assert.NotNull(json);
        using var doc = JsonDocument.Parse(json!);
        return doc.RootElement.Clone();
    }

    [Fact]
    public async Task EveryOp_RoundTripsSuccessfully()
    {
        var actions = new FakeHostActions();
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var cases = new (string Json, int ExpectedId, string ExpectedCall)[]
        {
            ("""{"id":1,"op":"open","args":{"messageId":"42"}}""", 1, "open:42"),
            ("""{"id":2,"op":"folder","args":{"messageId":"7"}}""", 2, "folder:7"),
            ("""{"id":3,"op":"saveas","args":{"messageId":"9"}}""", 3, "saveas:9"),
            ("""{"id":4,"op":"path","args":{"messageId":"11"}}""", 4, "path:11"),
            ("""{"id":5,"op":"copyimage","args":{"messageId":"12"}}""", 5, "copyimage:12"),
            ("""{"id":6,"op":"copy","args":{"text":"hello world"}}""", 6, "copy:hello world"),
            ("""{"id":7,"op":"link","args":{"url":"https://example.com/a?b=1"}}""", 7, "link:https://example.com/a?b=1"),
            ("""{"id":8,"op":"window","args":{"do":"min"}}""", 8, "window:min"),
            ("""{"id":9,"op":"window","args":{"do":"max"}}""", 9, "window:max"),
            ("""{"id":10,"op":"window","args":{"do":"hide"}}""", 10, "window:hide"),
            ("""{"id":11,"op":"theme","args":{"mode":"dark","dark":true,"bg":"#0a1c15"}}""", 11, "theme:dark:True:#0a1c15"),
            ("""{"id":12,"op":"rename","args":{"name":"  Work Laptop  "}}""", 12, "rename:Work Laptop"),
            ("""{"id":13,"op":"busy","args":{"on":true}}""", 13, "busy:True"),
            ("""{"id":14,"op":"restart","args":{}}""", 14, "restart"),
            ("""{"id":15,"op":"ready","args":{}}""", 15, "ready"),
        };

        foreach (var (json, expectedId, expectedCall) in cases)
        {
            var res = Parse(await bridge.HandleAsync(json, OwnPage));
            Assert.Equal(expectedId, res.GetProperty("re").GetInt32());
            Assert.True(res.GetProperty("ok").GetBoolean());
            Assert.Equal(expectedCall, actions.Calls[^1]);
        }
    }

    [Fact]
    public async Task SaveAsCancelled_ReturnsOkWithCancelledValue()
    {
        var actions = new FakeHostActions { SaveAsReturnsSaved = false };
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var res = Parse(await bridge.HandleAsync("""{"id":21,"op":"saveas","args":{"messageId":"5"}}""", OwnPage));
        Assert.Equal(21, res.GetProperty("re").GetInt32());
        Assert.True(res.GetProperty("ok").GetBoolean());
        Assert.Equal("cancelled", res.GetProperty("value").GetString());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("http://localhost:18787/")]
    [InlineData("http://127.0.0.1:8787/")]
    [InlineData("https://127.0.0.1:18787/")]
    [InlineData("http://127.0.0.1:18787.evil.com/")]
    [InlineData("https://ferry.invalid/index.html")]
    [InlineData("file:///C:/index.html")]
    [InlineData("http://user@127.0.0.1:18787/")]
    public async Task WrongOrigin_IsRefusedWithoutRunningAction(string? sourceUri)
    {
        var actions = new FakeHostActions();
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var raw = await bridge.HandleAsync("""{"id":1,"op":"ready","args":{}}""", sourceUri);
        Assert.Null(raw);
        Assert.Empty(actions.Calls);
    }

    [Fact]
    public async Task ServerFailedOrigin_OnlyAcceptedInServerFailedState()
    {
        var serverFailed = true;
        var actions = new FakeHostActions();
        var bridge = new HostBridge(actions, () => serverFailed ? HostBridge.ServerFailedOrigin : OwnOrigin);

        var ok = Parse(await bridge.HandleAsync("""{"id":1,"op":"restart","args":{}}""", "https://ferry.invalid/index.html"));
        Assert.True(ok.GetProperty("ok").GetBoolean());
        Assert.Single(actions.Calls);

        // Once server recovers, ferry.invalid must be refused.
        serverFailed = false;
        var refused = await bridge.HandleAsync("""{"id":2,"op":"ready","args":{}}""", "https://ferry.invalid/index.html");
        Assert.Null(refused);
        Assert.Single(actions.Calls);

        // Real server origin is now accepted.
        var ok2 = Parse(await bridge.HandleAsync("""{"id":3,"op":"ready","args":{}}""", OwnPage));
        Assert.True(ok2.GetProperty("ok").GetBoolean());
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("\"just a string\"")]
    [InlineData("[1,2,3]")]
    [InlineData("{}")]
    [InlineData("""{"id":"1","op":"ready"}""")]
    public async Task BadJsonOrMissingId_ReturnsErrorWithoutThrowing(string payload)
    {
        var actions = new FakeHostActions();
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var res = Parse(await bridge.HandleAsync(payload, OwnPage));
        Assert.False(res.GetProperty("ok").GetBoolean());
        Assert.False(string.IsNullOrWhiteSpace(res.GetProperty("error").GetString()));
        Assert.Empty(actions.Calls);
    }

    [Theory]
    [InlineData("""{"id":30,"op":"nope","args":{}}""")]
    [InlineData("""{"id":31}""")]
    [InlineData("""{"id":32,"op":123}""")]
    [InlineData("""{"id":33,"op":"ready","args":"bad"}""")]
    public async Task UnknownOrMalformedOp_ReturnsErrorWithMatchingRe(string payload)
    {
        var actions = new FakeHostActions();
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var res = Parse(await bridge.HandleAsync(payload, OwnPage));
        Assert.True(res.TryGetProperty("re", out _));
        Assert.False(res.GetProperty("ok").GetBoolean());
        Assert.Empty(actions.Calls);
    }

    [Theory]
    [InlineData("open", """{"messageId":"0"}""")]
    [InlineData("open", """{"messageId":"-1"}""")]
    [InlineData("folder", """{"messageId":"abc"}""")]
    [InlineData("saveas", """{"messageId":"+5"}""")]
    [InlineData("path", """{"messageId":" 5 "}""")]
    [InlineData("copyimage", """{"messageId":5}""")]
    [InlineData("open", """{"messageId":"99999999999999999999"}""")]
    [InlineData("open", """{}""")]
    public async Task BadMessageIds_AreRejected(string op, string argsJson)
    {
        var actions = new FakeHostActions();
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var res = Parse(await bridge.HandleAsync($$"""{"id":40,"op":"{{op}}","args":{{argsJson}}}""", OwnPage));
        Assert.Equal(40, res.GetProperty("re").GetInt32());
        Assert.False(res.GetProperty("ok").GetBoolean());
        Assert.Empty(actions.Calls);
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("file:///C:/Windows/win.ini")]
    [InlineData("mailto:test@example.com")]
    [InlineData("ms-settings:about")]
    [InlineData("data:text/html,hi")]
    [InlineData("/relative/path")]
    [InlineData("http://")]
    [InlineData("")]
    public async Task BadLinks_AreRejected(string url)
    {
        var actions = new FakeHostActions();
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var payload = JsonSerializer.Serialize(new { id = 50, op = "link", args = new { url } });
        var res = Parse(await bridge.HandleAsync(payload, OwnPage));
        Assert.Equal(50, res.GetProperty("re").GetInt32());
        Assert.False(res.GetProperty("ok").GetBoolean());
        Assert.Empty(actions.Calls);
    }

    [Theory]
    [InlineData("""{"id":60,"op":"window","args":{"do":"close"}}""")]
    [InlineData("""{"id":61,"op":"theme","args":{"mode":"auto","dark":true,"bg":"#0a1c15"}}""")]
    [InlineData("""{"id":62,"op":"theme","args":{"mode":"dark","dark":"yes","bg":"#0a1c15"}}""")]
    [InlineData("""{"id":63,"op":"theme","args":{"mode":"dark","dark":true,"bg":"#fff"}}""")]
    [InlineData("""{"id":64,"op":"theme","args":{"mode":"dark","dark":true,"bg":"#12345g"}}""")]
    [InlineData("""{"id":65,"op":"rename","args":{"name":"   "}}""")]
    [InlineData("""{"id":66,"op":"rename","args":{"name":"12345678901234567890123456789012345678901"}}""")]
    [InlineData("""{"id":67,"op":"busy","args":{"on":"true"}}""")]
    [InlineData("""{"id":68,"op":"copy","args":{"text":123}}""")]
    public async Task InvalidArgumentsForOtherOps_AreRejected(string payload)
    {
        var actions = new FakeHostActions();
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var res = Parse(await bridge.HandleAsync(payload, OwnPage));
        Assert.False(res.GetProperty("ok").GetBoolean());
        Assert.Empty(actions.Calls);
    }

    [Fact]
    public async Task ThrowingAction_ReturnsShortErrorAndDoesNotThrow()
    {
        var actions = new FakeHostActions
        {
            ThrowOnNext = new HostActionException("File unavailable."),
        };
        var bridge = new HostBridge(actions, () => OwnOrigin);

        var known = Parse(await bridge.HandleAsync("""{"id":70,"op":"open","args":{"messageId":"1"}}""", OwnPage));
        Assert.Equal(70, known.GetProperty("re").GetInt32());
        Assert.False(known.GetProperty("ok").GetBoolean());
        Assert.Equal("File unavailable.", known.GetProperty("error").GetString());

        actions.ThrowOnNext = new InvalidOperationException("internal stack detail");
        var unexpected = Parse(await bridge.HandleAsync("""{"id":71,"op":"open","args":{"messageId":"1"}}""", OwnPage));
        Assert.Equal(71, unexpected.GetProperty("re").GetInt32());
        Assert.False(unexpected.GetProperty("ok").GetBoolean());
        Assert.Equal("Action failed.", unexpected.GetProperty("error").GetString());
    }

    [Fact]
    public void HostPreferences_SavesAndLoadsWithSystemFollow()
    {
        var dir = Path.Combine(Path.GetTempPath(), "ferry-prefs-test-" + Guid.NewGuid().ToString("N"));
        var path = Path.Combine(dir, "host.json");
        try
        {
            var initial = HostPreferences.Load(path, () => true);
            Assert.Null(initial.Mode);
            Assert.True(initial.Dark);
            Assert.Equal(HostPreferences.DefaultDarkBg, initial.Bg);

            HostPreferences.Save(path, "light", false, "#d5e4da");
            var light = HostPreferences.Load(path, () => true);
            Assert.Equal("light", light.Mode);
            Assert.False(light.Dark);
            Assert.Equal("#d5e4da", light.Bg);

            // System mode follows OS flip even if saved colour was from the other theme.
            HostPreferences.Save(path, "system", true, "#0a1c15");
            var flipped = HostPreferences.Load(path, () => false);
            Assert.Equal("system", flipped.Mode);
            Assert.False(flipped.Dark);
            Assert.Equal(HostPreferences.DefaultLightBg, flipped.Bg);
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
        }
    }
}
