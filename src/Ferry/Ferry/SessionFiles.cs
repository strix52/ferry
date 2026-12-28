using System.IO;

namespace Ferry;

// Temporary files Ferry hands to other apps (drag-out) or uploads itself
// (pasted screenshots). Each run has its own folder under %TEMP%\Ferry\sessions,
// and each file its own subfolder, so names never collide or need a suffix.
//
// A drop target can still be reading a file after the drop, or after Ferry
// exits, so old sessions are removed at the next start, not on exit. A lock file
// beside each folder marks it as live; Windows deletes it when the process ends.
internal sealed class SessionFiles(string root) : IDisposable
{
    private const int MaxPath = 259;
    private const int MinNameLength = 32;

    private static readonly HashSet<string> DeviceNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    };

    private readonly string _folder = Path.Combine(root, Guid.NewGuid().ToString("N"));
    private FileStream? _lock;
    private int _next;

    public static string DefaultRoot => Path.Combine(Path.GetTempPath(), "Ferry", "sessions");

    // A free path that ends in the given name. The caller creates the file.
    public string NewPath(string? name)
    {
        if (_lock is null)
        {
            Directory.CreateDirectory(root);
            _lock = new FileStream(LockPath(_folder), FileMode.CreateNew, FileAccess.Write,
                FileShare.None, bufferSize: 1, FileOptions.DeleteOnClose);
        }
        var folder = Path.Combine(_folder, (++_next).ToString());
        Directory.CreateDirectory(folder);
        return Path.Combine(folder, SafeName(name, Math.Max(MinNameLength, MaxPath - folder.Length - 1)));
    }

    // Copies in chunks so a long copy can stop as soon as nobody wants it.
    // False means it stopped early and left nothing behind.
    public static async Task<bool> CopyAsync(string source, string destination, Func<bool> stillWanted)
    {
        var done = false;
        try
        {
            await using var input = new FileStream(source, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete, bufferSize: 1, FileOptions.Asynchronous | FileOptions.SequentialScan);
            await using var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write,
                FileShare.None, bufferSize: 1, FileOptions.Asynchronous);
            var buffer = new byte[1024 * 1024];
            int read;
            while ((read = await input.ReadAsync(buffer).ConfigureAwait(false)) > 0)
            {
                if (!stillWanted()) return false;
                await output.WriteAsync(buffer.AsMemory(0, read)).ConfigureAwait(false);
            }
            done = true;
            return true;
        }
        finally
        {
            if (!done) Remove(destination);
        }
    }

    // Removes a file made with NewPath, and its subfolder.
    public static void Remove(string path)
    {
        try
        {
            File.Delete(path);
            Directory.Delete(Path.GetDirectoryName(path)!);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            App.Log($"session file kept: {ex.Message}");
        }
    }

    public static void RemoveOldSessions(string root)
    {
        if (!Directory.Exists(root)) return;
        foreach (var folder in Directory.GetDirectories(root))
        {
            if (!Guid.TryParseExact(Path.GetFileName(folder), "N", out _)) continue;
            try
            {
                // Fails while the owning process is alive.
                File.Delete(LockPath(folder));
                Directory.Delete(folder, recursive: true);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                App.Log($"session folder kept: {ex.Message}");
            }
        }
    }

    internal static string SafeName(string? name, int maxLength)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var safe = new string((name ?? "").Select(c => invalid.Contains(c) ? '_' : c).ToArray())
            .Trim().TrimEnd('.', ' ');
        if (safe.Length == 0) return "file";
        // Windows reads "NUL.txt" as the device too.
        if (DeviceNames.Contains(safe.Split('.')[0].TrimEnd())) safe = "_" + safe;
        if (safe.Length <= maxLength) return safe;

        var extension = Path.GetExtension(safe);
        if (extension.Length > maxLength / 2) extension = "";
        var keep = maxLength - extension.Length;
        if (char.IsHighSurrogate(safe[keep - 1])) keep--;
        return safe[..keep].TrimEnd('.', ' ') + extension;
    }

    private static string LockPath(string folder) => folder + ".lock";

    public void Dispose()
    {
        _lock?.Dispose();
        _lock = null;
    }
}
