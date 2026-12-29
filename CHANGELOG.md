# Changelog

## 0.18.0

- Replaced both the Windows and phone interfaces with one shared web interface served from
  `public/`. Wide Windows windows show sent items on the left and received items on
  the right; narrow windows and phones show one chronological stream.
- Switched the Windows desktop window to a thin WPF shell hosting the shared page through
  Microsoft Edge WebView2. The view suspends after 30 seconds hidden and disposes after
  30 minutes idle while Kestrel keeps serving. When WebView2 is missing or crashes repeatedly,
  Ferry shows a fallback panel with a download or reload button and **Open in browser**.
- Added search (`Ctrl+F` on Windows, search icon on phone), multi-select actions (copy, save,
  delete), video stills, in-page video playback in the viewer, and an All Media
  gallery grouped by day for photos, videos, and PDFs.
- Added the new app mark, phone web manifest and icons, and taskbar-aware dark and light tray
  icons.
- Updated the tray menu to **Show Ferry**, **Connect phone** (opens Settings with the pairing QR
  code, replacing the separate 30-second QR popup), **Send clipboard**, and **Exit**. Added the
  `Ctrl+Alt+V` global shortcut to send clipboard text, images, or copied files from anywhere.
- Only one Ferry runs per Windows user and port.
- Messages reach every device in the order the server saved them, and long WebSocket messages
  are read whole.
- Retrying an upload after a lost response no longer creates a duplicate.
- Replacing the pairing code disconnects devices that use the old code at once. Settings then
  shows the phone as not paired until one connects with the new code.
- Storage cleanup deletes only the files listed in the preview.
- Opening a file with no default app shows the Windows app picker.
- The firewall rule from the source installer covers Private and Public networks.
  Earlier versions covered Public networks only.
- The Start menu shortcut is repaired when Windows notifications cannot use it.
- Existing message history (`flow.db`), stored files, `ferryctl` commands, and the browser/server
  HTTP and WebSocket protocol stay compatible on upgrade.
- Added automated client, WebView2 host, and visual design-match tests.

## 0.17.0

- Windows file rows now have **Copy path**, which copies the full local stored-file path for
  scripts and desktop agents without exposing that path to the phone API.
- PCs with a fixed `D:` drive now keep Ferry data under `D:\Ferry\data`, migrate the existing
  LocalAppData store on first launch, and start Save As in `D:\Ferry\Downloads`.
- Added the `ferryctl` agent command for connection status, guarded text and file sends, compact
  recent-item previews, focused full-text reads, and pulling a chosen or latest file without
  opening the UI.
- Added authenticated `GET /api/presence`, an additive one-shot view of the existing WebSocket
  presence list for local automation.
- Windows startup now keeps Ferry in the tray. Run `Ferry.exe --show-window` to open the main
  window directly, or choose **Show Ferry** from the tray menu.
- The tray menu can show a pairing QR without opening the main window. That window closes after
  30 seconds.
- `ferryctl` rejects malformed `status` and `pull` commands, discards interrupted file pulls,
  and reports HTTP rejections separately from server outages.

## 0.16.0 — Crossing

Reliability and reach. Everything here removes a gesture or a failure mode in a flow that
already existed; nothing adds a concept to learn.

### Phone client

- The tab reconnects when it comes back to the foreground instead of waiting for the socket to
  notice it died. Unlock the phone, switch to Ferry, and the thread is current. Both reconnect
  loops now back off with jitter rather than retrying at a fixed interval forever.
- Filter the thread by sender, filename, or text.
- Pick a whole folder to send. `webkitdirectory` works on Chrome for Android 132 and up.

### Windows client

- New media gallery. The header's image button opens every picture in the thread as a grid,
  newest first, paged 120 at a time. Clicking a tile opens the existing viewer, so arrow keys
  still page through the run. It reads the full thread rather than the filtered view.
- Paste a screenshot or a copied file straight into the composer. Clipboard images are stamped
  with a timestamp so a thread of screenshots stays tellable apart after download.
- Twenty photos from the phone arrive as twenty messages and used to fire twenty toasts. Inbound
  notifications now coalesce into one summary after arrivals stop, and replace each other in
  Action Center rather than stacking.
- The pinned strip no longer shifts its heading from centre to left when expanded.
- Filter the thread by sender, filename, or text.

### Server

- `GET /api/download/:id` honours `Range`, so a large video seeks and resumes instead of
  restarting. Additive amendment to the wire contract; the conformance suite gained six checks
  and lost none.

### Release status

Unchanged from 0.15.0: a personal beta for trusted local networks, unsigned, plain HTTP, not
hardened for public Wi-Fi or internet exposure.

## 0.15.0 — Passage

Ferry is now a single-process native Windows app with an in-process Kestrel server and a matching Android browser client.

### Highlights

- Replaced the Node server and launcher with one WPF host.
- Added the Passage object-current interface across Windows and mobile web.
- Added text and file transfer, Pin, Draft, Read state, Upload queue, image previews, notifications, themes, cleanup, and pairing.
- Added a stable per-user Windows install, Start menu shortcut, autostart, and tray behavior.
- Preserved the original HTTP, WebSocket, and SQLite wire contract with conformance coverage.

### Release status

This is a personal beta for trusted local networks. It is not hardened for public Wi-Fi or internet exposure, and the Windows executable is unsigned.
