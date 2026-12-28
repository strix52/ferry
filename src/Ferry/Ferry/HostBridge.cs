using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;

namespace Ferry;

internal interface IHostActions
{
    Task OpenFileAsync(int messageId);
    Task ShowInFolderAsync(int messageId);
    Task<bool> SaveAsAsync(int messageId);
    Task CopyPathAsync(int messageId);
    Task CopyImageAsync(int messageId);
    Task CopyTextAsync(string text);
    Task OpenLinkAsync(Uri uri);
    Task WindowActionAsync(string action);
    Task ApplyThemeAsync(string mode, bool dark, string bg);
    Task RenameDeviceAsync(string name);
    Task SetBusyAsync(bool on);
    Task RestartServerAsync();
    Task NotifyReadyAsync();
}

internal sealed class HostActionException(string message) : Exception(message);

// Pure message router between the page and native host actions.
// Keeps WebView2 and WPF types out so unit tests can exercise every rule.
internal sealed class HostBridge(
    IHostActions actions,
    Func<string> getAllowedOrigin,
    Action<string>? log = null)
{
    internal const string ServerFailedOrigin = "https://ferry.invalid";
    internal const int MaxDeviceNameLength = 40;

    public async Task<string?> HandleAsync(string messageJson, string? sourceUri)
    {
        if (!IsAllowedOrigin(sourceUri, getAllowedOrigin()))
        {
            log?.Invoke($"bridge: refused message from untrusted origin");
            return null;
        }

        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(messageJson);
        }
        catch (JsonException)
        {
            return ErrorJson(null, "Invalid message.");
        }

        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
                return ErrorJson(null, "Invalid message.");

            if (!root.TryGetProperty("id", out var idEl) || !IsValidId(idEl))
                return ErrorJson(null, "Missing id.");

            if (!root.TryGetProperty("op", out var opEl) || opEl.ValueKind != JsonValueKind.String)
                return ErrorJson(idEl, "Missing op.");

            var op = opEl.GetString()!;
            var hasArgs = root.TryGetProperty("args", out var argsEl);
            if (hasArgs && argsEl.ValueKind is not (JsonValueKind.Object or JsonValueKind.Null or JsonValueKind.Undefined))
                return ErrorJson(idEl, "Invalid args.");

            try
            {
                switch (op)
                {
                    case "open":
                        if (!TryReadMessageId(hasArgs ? argsEl : default, out var openId))
                            return ErrorJson(idEl, "Invalid messageId.");
                        await actions.OpenFileAsync(openId);
                        return OkJson(idEl);

                    case "folder":
                        if (!TryReadMessageId(hasArgs ? argsEl : default, out var folderId))
                            return ErrorJson(idEl, "Invalid messageId.");
                        await actions.ShowInFolderAsync(folderId);
                        return OkJson(idEl);

                    case "saveas":
                        if (!TryReadMessageId(hasArgs ? argsEl : default, out var saveId))
                            return ErrorJson(idEl, "Invalid messageId.");
                        var saved = await actions.SaveAsAsync(saveId);
                        return saved ? OkJson(idEl) : OkJson(idEl, "cancelled");

                    case "path":
                        if (!TryReadMessageId(hasArgs ? argsEl : default, out var pathId))
                            return ErrorJson(idEl, "Invalid messageId.");
                        await actions.CopyPathAsync(pathId);
                        return OkJson(idEl);

                    case "copyimage":
                        if (!TryReadMessageId(hasArgs ? argsEl : default, out var imageId))
                            return ErrorJson(idEl, "Invalid messageId.");
                        await actions.CopyImageAsync(imageId);
                        return OkJson(idEl);

                    case "copy":
                        if (!TryReadString(hasArgs ? argsEl : default, "text", out var text))
                            return ErrorJson(idEl, "Invalid text.");
                        await actions.CopyTextAsync(text);
                        return OkJson(idEl);

                    case "link":
                        if (!TryReadString(hasArgs ? argsEl : default, "url", out var urlText)
                            || !TryParseHttpUrl(urlText, out var uri))
                            return ErrorJson(idEl, "Invalid link.");
                        await actions.OpenLinkAsync(uri);
                        return OkJson(idEl);

                    case "window":
                        if (!TryReadString(hasArgs ? argsEl : default, "do", out var winAction)
                            || winAction is not ("min" or "max" or "hide"))
                            return ErrorJson(idEl, "Invalid window action.");
                        await actions.WindowActionAsync(winAction);
                        return OkJson(idEl);

                    case "theme":
                        if (!TryReadString(hasArgs ? argsEl : default, "mode", out var mode)
                            || mode is not ("system" or "light" or "dark")
                            || !TryReadBool(hasArgs ? argsEl : default, "dark", out var dark)
                            || !TryReadString(hasArgs ? argsEl : default, "bg", out var bg)
                            || !IsValidHexColor(bg))
                            return ErrorJson(idEl, "Invalid theme.");
                        await actions.ApplyThemeAsync(mode, dark, bg);
                        return OkJson(idEl);

                    case "rename":
                        if (!TryReadString(hasArgs ? argsEl : default, "name", out var rawName))
                            return ErrorJson(idEl, "Invalid name.");
                        var name = rawName.Trim();
                        if (name.Length == 0 || name.Length > MaxDeviceNameLength)
                            return ErrorJson(idEl, "Invalid name.");
                        await actions.RenameDeviceAsync(name);
                        return OkJson(idEl);

                    case "busy":
                        if (!TryReadBool(hasArgs ? argsEl : default, "on", out var busyOn))
                            return ErrorJson(idEl, "Invalid busy flag.");
                        await actions.SetBusyAsync(busyOn);
                        return OkJson(idEl);

                    case "restart":
                        await actions.RestartServerAsync();
                        return OkJson(idEl);

                    case "ready":
                        await actions.NotifyReadyAsync();
                        return OkJson(idEl);

                    default:
                        return ErrorJson(idEl, "Unknown op.");
                }
            }
            catch (HostActionException ex)
            {
                return ErrorJson(idEl, ex.Message);
            }
            catch (Exception ex)
            {
                log?.Invoke($"bridge op {op} failed: {ex.Message}");
                return ErrorJson(idEl, "Action failed.");
            }
        }
    }

    public static bool IsAllowedOrigin(string? candidateUri, string? allowedOrigin)
    {
        if (string.IsNullOrWhiteSpace(candidateUri) || string.IsNullOrWhiteSpace(allowedOrigin))
            return false;
        if (!Uri.TryCreate(candidateUri, UriKind.Absolute, out var candidate))
            return false;
        if (!Uri.TryCreate(allowedOrigin, UriKind.Absolute, out var allowed))
            return false;
        if (candidate.Scheme is not ("http" or "https") || allowed.Scheme is not ("http" or "https"))
            return false;
        if (!string.IsNullOrEmpty(candidate.UserInfo))
            return false;

        return string.Equals(candidate.Scheme, allowed.Scheme, StringComparison.OrdinalIgnoreCase)
            && string.Equals(candidate.Host, allowed.Host, StringComparison.OrdinalIgnoreCase)
            && candidate.Port == allowed.Port;
    }

    public static bool TryParseHttpUrl(string? raw, out Uri uri)
    {
        uri = null!;
        if (string.IsNullOrWhiteSpace(raw)) return false;
        if (!Uri.TryCreate(raw.Trim(), UriKind.Absolute, out var parsed)) return false;
        if (parsed.Scheme is not ("http" or "https")) return false;
        if (string.IsNullOrEmpty(parsed.Host)) return false;
        uri = parsed;
        return true;
    }

    public static bool IsValidHexColor(string? value)
    {
        if (value is not { Length: 7 } || value[0] != '#') return false;
        for (var i = 1; i < 7; i++)
        {
            if (!Uri.IsHexDigit(value[i])) return false;
        }
        return true;
    }

    private static bool IsValidId(JsonElement el) =>
        el.ValueKind == JsonValueKind.Number
        && (el.TryGetInt64(out _) || (el.TryGetDouble(out var d) && double.IsFinite(d)));

    private static bool TryReadMessageId(JsonElement args, out int id)
    {
        id = 0;
        if (!TryReadString(args, "messageId", out var raw)) return false;
        return int.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out id) && id > 0;
    }

    private static bool TryReadString(JsonElement args, string name, out string value)
    {
        value = "";
        if (args.ValueKind != JsonValueKind.Object) return false;
        if (!args.TryGetProperty(name, out var prop) || prop.ValueKind != JsonValueKind.String) return false;
        value = prop.GetString() ?? "";
        return true;
    }

    private static bool TryReadBool(JsonElement args, string name, out bool value)
    {
        value = false;
        if (args.ValueKind != JsonValueKind.Object) return false;
        if (!args.TryGetProperty(name, out var prop)) return false;
        if (prop.ValueKind == JsonValueKind.True) { value = true; return true; }
        if (prop.ValueKind == JsonValueKind.False) { value = false; return true; }
        return false;
    }

    private static string OkJson(JsonElement idEl, string? value = null)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            writer.WritePropertyName("re");
            idEl.WriteTo(writer);
            writer.WriteBoolean("ok", true);
            if (value is not null)
                writer.WriteString("value", value);
            writer.WriteEndObject();
        }
        return Encoding.UTF8.GetString(stream.ToArray());
    }

    private static string ErrorJson(JsonElement? idEl, string error)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            if (idEl is { } id)
            {
                writer.WritePropertyName("re");
                id.WriteTo(writer);
            }
            writer.WriteBoolean("ok", false);
            writer.WriteString("error", error);
            writer.WriteEndObject();
        }
        return Encoding.UTF8.GetString(stream.ToArray());
    }
}
