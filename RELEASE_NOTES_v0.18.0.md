# Ferry v0.18.0

Ferry 0.18.0 replaces both the Windows and phone screens with one shared ticket-style interface and hosts the desktop window in Microsoft Edge WebView2. Existing message history, files, `ferryctl` commands, and the wire protocol stay compatible.

## Changes

- Windows and phone now run the same interface from `public/`. On a wide Windows window, sent counterfoils appear on the left and received tickets appear on the right; on narrow windows and phones, both appear in one stream.
- `Ferry.exe` hosts that page inside a thin WPF + WebView2 window. When hidden to the tray, the idle WebView2 view suspends after 30 seconds and disposes after 30 minutes while Kestrel keeps serving. If the WebView2 Runtime is missing or crashes twice, Ferry shows a fallback panel with a download or reload button and **Open in browser**.
- Added search (`Ctrl+F` on Windows, search button on phone), multi-select copy/save/delete, video stills extracted in the browser, in-page video playback in the viewer, and an All Media view grouped by day for photos, videos, and PDFs.
- Updated the app icon, phone Add to Home Screen icons and web manifest, and dark/light tray icons that follow the Windows taskbar theme.
- Replaced the tray's 30-second QR popup with **Connect phone**, which opens Ferry's Settings view. Added **Send clipboard** to the tray menu and the global `Ctrl+Alt+V` shortcut to send clipboard text, images, or copied files from anywhere.
- Fixed single-instance locking per user and port, server broadcast ordering, whole-message WebSocket reads, duplicate uploads after a dropped response, immediate rejection of replaced pairing codes, cleanup deleting only the previewed files, opening unknown file types via Windows' app picker, Private-profile firewall rules in `Install-FerryWindows.ps1`, and Start menu shortcut repair for toasts.
- Added automated client, WebView2 host, and visual design-match test coverage.
- Existing `flow.db` databases, stored files, `ferryctl` commands, and the HTTP/WebSocket wire protocol are unchanged.

## Install or upgrade

1. Download `ferry-windows-x64-v0.18.0.zip` and its `.sha256` file from this release.
2. Verify the ZIP checksum, then extract the complete archive. Keep `public` beside `Ferry.exe`, because both the desktop window and the phone browser load the interface from it.
3. Make sure the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) is installed (already present on Windows 11 and most updated Windows 10 PCs).
4. Run `Ferry.exe`. It starts in the tray; choose **Show Ferry**, **Connect phone**, or **Send clipboard** there, or run `Ferry.exe --show-window` to open the window immediately.
5. If you use the source installer, rerun `npm run install:windows` to update `Ferry.exe`, `ferryctl`, the Start menu shortcut, and the firewall rule.

The archive contains `Ferry.exe`, `ferryctl.exe`, and the shared `public` interface. It is self-contained for Windows x64 and does not need Node.js or a separate .NET runtime, though the desktop window requires the WebView2 Runtime. Ferry remains an unsigned beta for trusted local networks; do not expose its HTTP port to the internet or public Wi-Fi.
