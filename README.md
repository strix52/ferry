<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/header-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/header-light.png">
    <img src="assets/header-light.png" width="880" alt="Ferry — A tiny local bridge for notes and files between your laptop and phone.">
  </picture>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-481e35?labelColor=0a1c15"></a>
  <a href="https://github.com/strix52/ferry/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/strix52/ferry?label=release&color=214a39&labelColor=0a1c15"></a>
  <img alt=".NET 10" src="https://img.shields.io/badge/.NET-10-2b4234?labelColor=0a1c15">
  <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-3a584b?labelColor=0a1c15">
  <img alt="LAN only" src="https://img.shields.io/badge/scope-LAN%20only-1a3429?labelColor=0a1c15">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/preview-laptop-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/preview-laptop-light.png">
    <img src="assets/preview-laptop-light.png" width="600" alt="Ferry on Windows showing pinned items, the composer, and sent counterfoils on the left, and received photo, PDF, and note tickets on the right">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/preview-phone-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/preview-phone-light.png">
    <img src="assets/preview-phone-light.png" width="192" alt="The same Ferry thread open in a phone browser showing received notes, a photo, a link, sent stubs, and pinned items">
  </picture>
</p>

Ferry gives your own devices one shared thread on your local network. Drop in a note, photo, PDF, APK, or other file, and it shows up on the other screen without an account or cloud upload.

The laptop runs the server; the phone opens a browser tab. One C# executable hosts Kestrel in-process inside a thin WPF window that shows the same web page through Microsoft Edge WebView2, backed by one SQLite database and uploaded files on your own disk.

> **Personal beta.** Ferry covers daily LAN transfers. It is an unsigned, LAN-only utility, not a hardened internet service. Use it only on a network you trust.

## Download

Download the Windows x64 ZIP and its `.sha256` file from [the latest release](https://github.com/strix52/ferry/releases/latest). Verify the checksum, then extract the whole archive.

The release is self-contained for 64-bit Windows and does not need Node.js or a separate .NET runtime. The desktop window requires the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/), which is preinstalled on Windows 11 and most updated Windows 10 PCs. If WebView2 is missing, Ferry shows a fallback panel with a download link and an **Open in browser** button so the server still works. Because the executable is not code-signed, Windows may show a reputation warning on first launch.

Keep the `public` folder beside `Ferry.exe`; both the Windows window and the phone browser load the interface from it. Run `Ferry.exe` to start in the tray, or run `Ferry.exe --show-window` to open the desktop window. The archive also includes `ferryctl.exe` for commands from that folder.

## Windows install

Ferry includes a source-install script for daily autostart:

```powershell
npm run install:windows
```

That builds the release executable, creates a Start menu shortcut named **Ferry**, installs the `ferryctl` command shim, and adds a per-user autostart entry. When run elevated, it also adds a Windows Firewall rule for Private and Public profiles; otherwise it prints the command to run. Windows startup opens Ferry in the notification area; launching it from the Start menu opens the window. Ferry continues serving in-process and raises a Windows notification when items arrive. Directly launching `Ferry.exe` also starts in the tray; pass `--show-window` to open the main window.

To remove the Start menu shortcut, `ferryctl` command, and autostart entry:

```powershell
npm run uninstall:windows
```

On a PC with a ready fixed `D:` drive, Ferry keeps its database and received files in
`D:\Ferry\data`, and Save As starts in `D:\Ferry\Downloads`. An existing LocalAppData
store is migrated on first launch. PCs without `D:` use `%LOCALAPPDATA%\Ferry\data`
and `%USERPROFILE%\Downloads\Ferry`. `FERRY_DATA_DIR` and a portable `data` folder
override both.

## Features

| Area | What Ferry does |
| --- | --- |
| Thread | Split view on a wide Windows window (sent counterfoils on the left, received tickets on the right) and one chronological stream on narrow windows and phones. |
| Notes & links | Send text, codes, and links; copy with one click or `Ctrl+C`; pin up to 5 items to the top strip; search by text or filename (`Ctrl+F`). |
| Files & folders | Drag and drop files, paste clipboard images or files, or send whole folders (up to 1 GB per file). Save, open, show in folder, copy local path on Windows, or open on the laptop from the phone. Multi-select to copy, save, or delete items together. |
| Media | Inline photo thumbnails, video stills, an All Media gallery grouped by day (photos, videos, and PDFs), and a zoomable viewer with in-page video playback. |
| Connect | Pair with a QR code or pairing link in Settings, rename either device, or replace the pairing code. |
| Appearance | Light, dark, and system theme modes synced across the page, window frame, and tray menu, plus a taskbar-aware tray icon. |
| Storage | Show disk usage against the storage limit and delete unpinned files older than 7, 15, 30, or a custom number of days. |

## Agent command

The Windows installer also adds `ferryctl`, a compact JSON command for local coding agents and scripts:

```powershell
ferryctl status
ferryctl send-text "Build finished"
ferryctl send-file D:\path\report.pdf
ferryctl recent --limit 5
ferryctl read latest
ferryctl pull latest
ferryctl pull 42 --to D:\Ferry\Downloads
```

`send-text` and `send-file` first verify that another Ferry device is connected. If the phone is
not present, they return `phone_not_connected` instead of leaving an item in the thread and tell
the caller to open Ferry on the phone. `pull` saves into `D:\Ferry\Downloads` by default on PCs
with a ready fixed `D:` drive, using a collision-safe filename.

`recent` keeps text previews to 200 characters; use `read` only when the full note is needed.
Every result is a single JSON line. Exit code `0` means success; `2` is command usage, `3` means
Ferry is not running, `4` means the phone is not connected, `5` means a requested item or file
was not found or could not be read, and `6` means Ferry rejected the request.

Press `Ctrl+Alt+F` to show or hide Ferry from anywhere, or `Ctrl+Alt+V` to send the current
clipboard (text, an image, or copied files) without opening the window. The notification-area menu
offers **Show Ferry**, **Connect phone** (opens Settings with the pairing QR code),
**Send clipboard**, and **Exit**.

## Security scope

Ferry is for a trusted home network, and its only boundary is a shared pairing token. Scan the QR code from the laptop once; the phone stores the token for later visits.

Do not expose Ferry to public Wi-Fi, the open internet, or a forwarded port. The token keeps casual LAN access out. It does not make Ferry safe as an internet-facing service.

See [SECURITY.md](SECURITY.md) for the current security boundary and reporting guidance.

## Current limits

- Windows x64 host only (the desktop window requires WebView2 Runtime); the phone side is a browser client.
- Trusted local network only, over plain HTTP.
- Up to 1 GB per uploaded file.
- No code signing or automatic updater.
- No accounts, cloud relay, folder sync, or multi-user permissions.

## Architecture

```mermaid
flowchart LR
  Phone["Phone browser"]
  subgraph Ferry["Ferry.exe - single host on the laptop"]
    WebView["WPF + WebView2 window<br/>(public/)"]
    Kestrel["Kestrel HTTP server"]
  end
  Phone <-->|"HTTP + WebSocket on :8787"| Kestrel
  WebView <-->|"localhost HTTP + WebSocket"| Kestrel
  Kestrel --> DB[("flow.db<br/>message history")]
  Kestrel --> Files["data/files/<br/>uploaded files"]
```

There is no separate background service. Closing the window hides Ferry to the notification area and suspends, then disposes, the idle WebView2 view while Kestrel keeps serving; **Exit** in the tray menu ends the app and the server together.

## Build from source

Requires the .NET 10 SDK and the Microsoft Edge WebView2 Runtime (for the desktop window). Node.js 24 or newer is needed only for the browser and protocol test suites.

```powershell
dotnet build src/Ferry/Ferry.slnx -c Release
dotnet run --project src/Ferry/Ferry -c Release -- --show-window
```

Ferry opens its window and shows a pairing QR code on first run (or under Settings). Scan it from the phone to connect over the LAN.

By default Ferry listens on port `8787`. Set `FERRY_PORT` to override.

## Project layout

```text
src/Ferry/             WPF WebView2 host, agent CLI, Kestrel server library, standalone host
public/index.html      Shared app shell (desktop window and phone browser)
public/ui.js           Interface components and interactions
public/bridge.js       Page-to-backend bridge contract
public/server.js       HTTP, WebSocket, upload queue, and WebView2 host client
public/style.css       Theme and layout
public/fonts/          Bundled Special Gothic fonts (OFL)
public/vendor/         Offline QR generator
data/                  Local runtime data, ignored by git
```

## Tech

- .NET 10 (C#, WPF, Microsoft Edge WebView2, ASP.NET Core Kestrel in-process)
- `Microsoft.Data.Sqlite`
- Vanilla HTML, CSS, and JavaScript shared by the desktop window and phone browser
- Vendored `qrcode-generator` for offline QR codes and bundled Special Gothic fonts

## Verification

```powershell
dotnet test src/Ferry/Ferry.slnx -c Release
npm test
npm run conformance
```

The conformance suite is the compatibility gate for the frozen browser/server protocol.

## Credits

Ferry vendors `public/vendor/qrcode.js`, based on `qrcode-generator` by Kazuhiko Arase, under the MIT License, and bundles the Special Gothic fonts under the SIL Open Font License 1.1 (`public/fonts/OFL.txt`).

## License

MIT. See [LICENSE](LICENSE).
