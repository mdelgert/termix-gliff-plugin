# Changelog

## 0.3.0

### Added

- Connect opens the host's Hyprland desktop in the gliff tab. The plugin runs `gliff-server --stdio` on the
  host through Termix's own SSH connection (your stored login, jump hosts and host key checks) and relays it
  to the browser over the plugin's socket, `/plugin-ws/gliff/session`
- Video is H.264 (4:2:0) decoded in the browser with WebCodecs, scaled to the tab, with frame acks so
  gliff-server adapts its bitrate
- Keyboard (by key position), mouse, wheel and the remote cursor. Click the picture to capture the
  keyboard; Shift+Escape releases it. Caps Lock and Num Lock follow when the server supports it
- Reconnects on its own after a drop or a setup error, with backoff; never after a version mismatch or when
  the remote user ended the session
- Stream statistics (fps, bitrate, size, encoder, chroma, round trip) behind a toggle
- Text clipboard both ways, off by default and only on a click
- Clear messages for a missing gliff-server, no Hyprland session, untrusted or changed host keys (as Termix
  gives them), a browser without WebCodecs, and too many open sessions (at most 4 per user)

### Security

- Only allow-listed gliff-server flags reach the host (`--output`, `--headless`, `--low-bandwidth`,
  `--video`, `--capture`, `--bitrate`), validated and shell-quoted; the program name is fixed
- The socket checks the Use gliff permission, connect access to the host and that your login is unlocked
  on every message, and ends the SSH session when your login ends

## 0.2.0

### Added

- The gliff tab opens from a host (Open in gliff, host context menu) for that host, or from the sidebar with
  a host picker. It shows the session layout: Check host, Connect (not active yet), a status line and the
  video area
- Check host: finds `gliff-server` on the host and shows its path and version, or why the check failed
  (untrusted or changed host key messages are shown as Termix gives them)
- New capabilities, used only by Check host: `network:serve` (the plugin's own
  `GET /plugin-api/gliff/hosts/:hostId/server` route), `ssh:connect` and `credentials:use` (to run the fixed
  command `command -v gliff-server && gliff-server --version` through Termix's SSH connection, with your
  stored login, jump hosts and host key checks) and `hosts:read` (to check you may connect to the host
  before anything runs)

## 0.1.0

### Added

- Project scaffold from the Termix plugin template
- A placeholder gliff tab opened from the sidebar
