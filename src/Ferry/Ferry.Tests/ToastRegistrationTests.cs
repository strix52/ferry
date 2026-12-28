using System;
using System.IO;
using Ferry;
using Xunit;
using static Ferry.ToastRegistration;

namespace Ferry.Tests;

// Only ever touches shortcuts in a temp folder.
public sealed class ToastRegistrationTests : IDisposable
{
    private readonly string _folder = Directory.CreateDirectory(
        Path.Combine(Path.GetTempPath(), "Ferry.Tests", Guid.NewGuid().ToString("N"))).FullName;
    private static readonly string Exe = Environment.ProcessPath!;
    private string Shortcut => Path.Combine(_folder, "Ferry.lnk");

    public void Dispose() => Directory.Delete(_folder, recursive: true);

    // The way the installer writes it.
    private void WriteWithScriptHost(string arguments)
    {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")!)!;
        var link = shell.CreateShortcut(Shortcut);
        link.TargetPath = Exe;
        link.Arguments = arguments;
        link.Save();
    }

    private string ReadArguments()
    {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")!)!;
        return shell.CreateShortcut(Shortcut).Arguments;
    }

    [Fact]
    public void InstallerShortcut_NeedsRegistrationUntilRewritten() => WpfTestHarness.RunInSta(() =>
    {
        WriteWithScriptHost("--show-window");
        Assert.Equal(ShortcutState.NeedsRegistration, Check(Shortcut, Exe));

        Write(Shortcut, Exe);
        Assert.Equal(ShortcutState.Good, Check(Shortcut, Exe));
        Assert.Equal("--show-window", ReadArguments());
    });

    [Fact]
    public void RegisteredShortcutWithoutTheArgument_OnlyNeedsArguments() => WpfTestHarness.RunInSta(() =>
    {
        // Saving over an existing shortcut keeps its aumid.
        Write(Shortcut, Exe);
        WriteWithScriptHost("");
        Assert.Equal(ShortcutState.NeedsArguments, Check(Shortcut, Exe));
    });

    [Fact]
    public void MissingShortcutOrOtherTarget_NeedsRegistration() => WpfTestHarness.RunInSta(() =>
    {
        Assert.Equal(ShortcutState.NeedsRegistration, Check(Shortcut, Exe));
        Write(Shortcut, Exe);
        Assert.Equal(ShortcutState.NeedsRegistration, Check(Shortcut, @"C:\elsewhere\Ferry.exe"));
    });
}
