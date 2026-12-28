using System.IO;
using System.Text.Json;

namespace Ferry;

// Per-device identity, mirroring the web client's persisted device
// (localStorage ferry_device): a stable id plus a display name.
public sealed record DeviceIdentity(string Id, string Name)
{
    public static string DefaultPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Ferry", "device.json");

    public static DeviceIdentity LoadOrCreate(string? path = null)
    {
        var filePath = path ?? DefaultPath;
        try
        {
            if (File.Exists(filePath))
            {
                var saved = JsonSerializer.Deserialize<DeviceIdentity>(File.ReadAllText(filePath));
                if (saved is { Id.Length: > 0, Name.Length: > 0 }) return saved;
            }
        }
        catch (Exception) { /* corrupt or unreadable: fall through to create */ }
        var fresh = new DeviceIdentity(Guid.NewGuid().ToString("N"), "Laptop");
        fresh.Save(filePath);
        return fresh;
    }

    public void Save(string? path = null)
    {
        var filePath = path ?? DefaultPath;
        try
        {
            var dir = Path.GetDirectoryName(filePath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(filePath, JsonSerializer.Serialize(this));
        }
        catch (IOException) { }
    }
}
