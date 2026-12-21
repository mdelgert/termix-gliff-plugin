# Changelog

## 1.1.0

gliff can now be set up per host. Turn it on in a host's Edit Host and the host gets a gliff button that
connects in one click. Hosts without it on work as before, from the host context menu and the sidebar.
No new capabilities.

### Added

- A **gliff** section in Edit Host (advanced view, with the SSH settings): **Enable gliff**, plus an optional
  **Video encoder** (Auto, GPU or CPU, sent as `--video`) and **Low bandwidth** (`--low-bandwidth`). The
  backend reads them for every session to that host and checks them again before use; options the browser
  sends still win
- A gliff button on the host row of every host with gliff on. It opens the host's gliff tab and connects at
  once. It is a connect action with a low priority, so it never replaces the host's default connection
- The sidebar host picker lists hosts with gliff on first, marked "(gliff on)"

### Changed

- **Open in gliff** (no row button, opens the tab without connecting) is now offered only for SSH hosts
  without gliff on; hosts with gliff on use the new button instead. The host context menu still opens the
  tab for any host

## 1.0.1

No changes to the plugin itself. This is the first release signed with this repo's own key and listed in
its custom Termix registry, `https://raw.githubusercontent.com/mdelgert/termix-gliff-plugin/registry/index.json`
(key fingerprint `656af649afc42603`). See the README's "Install from Custom Registry".

### Added

- Releases are signed with the repo's own Ed25519 key, published as a `.tmxplug.sig` asset next to the
  `.tmxplug`
- The Release workflow rebuilds the custom registry index (`index.json` on the `registry` branch) after
  every release, listing each signed release with its sha256, signature, size and capabilities

## 1.0.0

First stable release. Tested end to end on a Termix server (Docker) against a live Omarchy Hyprland desktop:
Check host, Connect, live H.264 video decoded with WebCodecs, and keyboard and mouse input. The 0.x versions
were never published, so everything listed under Added is new to anyone installing from a release.

### Added

- A gliff tab, opened from a host (Open in gliff, or its context menu) or from the sidebar with a host picker
- Check host: finds `gliff-server` on the host over Termix's SSH connection and shows its path and version
- Connect: runs `gliff-server --stdio` on the host through Termix's own SSH connection (stored login, jump
  hosts and host key checks as set up) and streams the desktop into the tab: H.264 decoded in the browser
  with WebCodecs, keyboard, mouse, wheel and the remote cursor (Shift+Escape releases the keyboard)
- Automatic reconnect with backoff, stream statistics, and an opt-in text clipboard
- At most 4 sessions per user; sessions end when your login ends or locks

### Changed

- The plugin is no longer marked work in progress; the manifest and docs describe it as ready to use
- Docs list what is tested and what is not yet (CPU encoding, jump hosts, an untrusted host key, non-US
  keyboard layouts, 4:4:4 colour)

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
