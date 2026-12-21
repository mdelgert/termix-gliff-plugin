# Changelog

## 1.2.5

No new capabilities.

### Added

- **Double-click the Super button to lock Super on.** It stays down across any number of keys (hop workspaces
  1, 2, 3 or close several windows) until you click the button again; a lock icon and a solid, outlined button
  show it. A single click is still one-shot Super. A lock is also released on disconnect, when the stream ends
  or drops, when the browser window loses focus, on Shift+Escape or when you click outside the desktop. A
  double click presses Super once (the second click turns the first click's one-shot into the lock), and a
  double click on a locked button just releases it

## 1.2.4

No new capabilities.

### Removed

- The **Fullscreen** button and its keyboard lock. Termix runs plugins in a sandboxed frame that may not go
  fullscreen, so the button could only show "Fullscreen is not available". Use the one-shot **Super** button to
  send Super. Everything else from 1.2.3 is unchanged

## 1.2.3

Clean-up polish after testing on a real Omarchy desktop: no keys in Options that the browser or the desktop
also use, a one-shot Super button, and fullscreen that sends every key to the remote. No new capabilities.

### Added

- A **Fullscreen** button (icon) in the session toolbar. The whole gliff tab fills the screen, toolbar
  included, so Super and Exit fullscreen stay at hand; a headless screen resizes to it and back. Where the
  browser has Keyboard Lock (Chromium), every key goes to the remote while fullscreen, Super, Ctrl+W and Esc
  included; hold Esc to leave. Without it, or if the page may not lock the keyboard, fullscreen still works;
  if the page may not go fullscreen at all, the tab says so

### Changed

- The toolbar **Super** button is one-shot: click it, then press a key, and the remote gets Super + that key;
  Super lets go right after the key. Shift, Ctrl, Alt and Super pressed in between keep it armed, so Super +
  Shift + 2 works. Click again to cancel. It still lets go on disconnect, blur, Shift+Escape or clicking
  outside the desktop

### Removed

- **Send Super with** (Right Ctrl, Right Alt or Menu key as Super): those keys clash with browser shortcuts
  (Ctrl+W closes the tab) and desktop bindings. Right Ctrl, Right Alt and Menu are themselves again, and the
  stored choice is cleared. Use the Super button, or Fullscreen for real Super

## 1.2.2

Choose which key sends Super. No new capabilities.

### Added

- **Send Super with** in Options (under **Takes effect at once**): **Off** (default), **Right Ctrl**, **Right
  Alt** or **Menu key**. The chosen key works as the remote's Super key and the browser never sees it; the
  others keep their normal behaviour. It applies at once without reconnecting and is remembered in this browser

### Changed

- **Send Super with** replaces 1.2.1's **Right Alt sends Super** switch. A switch that was on carries over as
  **Right Alt**; off or never set is **Off**
- Changing the choice while the old or new key is held lets go of it, so nothing stays down on the remote

## 1.2.1

Polish for using Super when your own desktop keeps the Super key, and no more disconnecting to change
settings. No new capabilities.

### Added

- A **Super** button in the session toolbar, usable while the stream plays. Click it to hold Super on the remote
  (the button turns solid and outlined), then press Return, Space, 1–9 or any key for a remote shortcut; click
  again to let go. Focus stays on the remote desktop, so the next key goes straight there. Super is let go on
  its own when you disconnect, when the stream ends or drops, when the browser window loses focus, or when you
  click outside the desktop
- **Right Alt sends Super** in Options: Right Alt works as Super on the remote, and the browser no longer sees
  it as Alt. It takes effect at once and is remembered in this browser

### Changed

- Screen, Monitor name and Keyboard layout in Options stay usable while connected. Changing Screen or Keyboard
  layout reconnects on its own with the new choice; a monitor name is applied with Enter, **Apply** or by
  leaving the field, and only when it is valid
- Options is split into **Screen and keyboard** (reconnects to apply) and **Takes effect at once** (Right Alt
  sends Super, Show local pointer, stats, clipboard)

### Fixed

- Physical Super, Right Alt as Super and the Super button share one remote Super key: letting go of one never
  releases the others, and the remote always ends with it up
- Held keys are let go before Disconnect sends its goodbye, so the remote gets the releases

## 1.2.0

Screen modes, a tidier player and more of upstream gliff: a private headless screen or a chosen monitor per
host or per session, sharper 4:4:4 colour where the browser can show it, pictures on the clipboard, and
keyboard layouts other than US. No new capabilities.

### Added

- **Screen** in a host's gliff section in Edit Host: **Auto (focused monitor)** (the default, as before),
  **Private headless screen** (`--headless`, a screen of its own sized to the tab and resized with it) or
  **Specific monitor** (`--output <name>`, with a **Monitor name** field). Stored values are checked again by
  the backend before use; a bad monitor name is dropped
- **Keyboard layout** in the host's gliff section: an XKB layout such as `de`, `fr`, `gb` or `ch(fr)`. The
  tab sends the matching XKB keymap in its Hello, as upstream's client does, so keys type on the remote what
  they say on your keyboard. Empty keeps the remote's own layout
- An **Options** panel in the gliff tab (collapsed by default) to pick the screen and keyboard layout for one
  session (Host default follows Edit Host), plus the stats and clipboard switches
- **Show local pointer** (Options, headless screens only): on a headless screen the picture already shows the
  remote pointer, so the local one is hidden unless this is on, as upstream's `--show-local-pointer`
- **4:4:4 colour (Dual420)**: when the browser has WebGL2 and `VideoFrame.copyTo`, the tab asks for Dual420
  and recombines the main and aux streams on the GPU (BT.709), so coloured text stays sharp. Without them,
  with **Low bandwidth**, or if drawing fails, it uses 4:2:0 (a failure reconnects once asking for 4:2:0)
- **Pictures on the clipboard**: **Send my clipboard** also offers a PNG, JPEG, WebP, GIF or BMP picture on
  your clipboard (up to 16 MB), and **Get remote picture** fetches the remote's picture as a preview with a
  download link (plugin frames can't put pictures on the local clipboard). Still off until you turn it on

### Changed

- The picture fills the tab without scrollbars: it is fitted to whole device pixels (no blurry or cut edges on
  HiDPI screens), and size changes are debounced before the remote is asked to resize
- The clipboard switch is now **Share clipboard**, and the stats and clipboard controls moved into Options
- An empty remote cursor shape shows the default pointer instead of none (upstream does the same), except on a
  headless screen

### Fixed

- Keys no longer stay held on the remote when the browser window loses focus
- Typing with an input method (IME composition) no longer sends stray keys
- Clicking the picture no longer scrolls the page to it
- Firefox's older `OSLeft`/`OSRight` names for the Super keys are sent as Super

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
