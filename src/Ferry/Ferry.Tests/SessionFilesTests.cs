using System;
using System.IO;
using System.Threading.Tasks;
using Ferry;
using Xunit;

namespace Ferry.Tests;

public sealed class SessionFilesTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "Ferry.Tests", Guid.NewGuid().ToString("N"));

    public void Dispose()
    {
        if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true);
    }

    [Theory]
    [InlineData("report.pdf", "report.pdf")]
    [InlineData(null, "file")]
    [InlineData("..", "file")]
    [InlineData(@"..\..\evil.exe", ".._.._evil.exe")]
    [InlineData("a:b?.txt. ", "a_b_.txt")]
    [InlineData("NUL.txt", "_NUL.txt")]
    public void SafeName_CannotLeaveTheFolderOrNameADevice(string? name, string expected) =>
        Assert.Equal(expected, SessionFiles.SafeName(name, 100));

    [Fact]
    public void SafeName_KeepsTheExtensionWhenItShortens() =>
        Assert.Equal(new string('a', 16) + ".txt", SessionFiles.SafeName(new string('a', 300) + ".txt", 20));

    [Fact]
    public async Task SameNames_GetSeparateFilesAndTheCopyIsIndependent()
    {
        Directory.CreateDirectory(_root);
        var stored = Path.Combine(_root, "stored");
        await File.WriteAllTextAsync(stored, "original");
        using var files = new SessionFiles(Path.Combine(_root, "sessions"));

        var first = files.NewPath("a.txt");
        var second = files.NewPath("a.txt");
        Assert.NotEqual(first, second);
        Assert.Equal("a.txt", Path.GetFileName(second));

        Assert.True(await SessionFiles.CopyAsync(stored, first, () => true));
        await File.WriteAllTextAsync(first, "edited");
        Assert.Equal("original", await File.ReadAllTextAsync(stored));
    }

    [Fact]
    public async Task CopyNobodyWants_LeavesNothingBehind()
    {
        Directory.CreateDirectory(_root);
        var stored = Path.Combine(_root, "stored");
        await File.WriteAllBytesAsync(stored, new byte[3 * 1024 * 1024]);
        using var files = new SessionFiles(Path.Combine(_root, "sessions"));
        var copy = files.NewPath("a.bin");

        var checks = 0;
        Assert.False(await SessionFiles.CopyAsync(stored, copy, () => ++checks < 2));
        Assert.False(Directory.Exists(Path.GetDirectoryName(copy)));
        Assert.True(File.Exists(stored));
    }

    [Fact]
    public void Cleanup_RemovesDeadSessionsOnly()
    {
        using var live = new SessionFiles(_root);
        var livePath = live.NewPath("live.txt");
        File.WriteAllText(livePath, "");
        string deadPath;
        using (var dead = new SessionFiles(_root))
        {
            deadPath = dead.NewPath("dead.txt");
            File.WriteAllText(deadPath, "");
        }
        var unrelated = Directory.CreateDirectory(Path.Combine(_root, "not-a-session"));

        SessionFiles.RemoveOldSessions(_root);

        Assert.True(File.Exists(livePath));
        Assert.False(File.Exists(deadPath));
        Assert.True(unrelated.Exists && Directory.Exists(unrelated.FullName));
    }
}
