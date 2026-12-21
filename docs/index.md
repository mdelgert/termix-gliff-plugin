gliff for Termix opens a [gliff](https://github.com/omacom/gliff) remote desktop session (a Hyprland desktop streamed over SSH) to one of your Termix hosts, right in the browser.

## Status

Version 1.2.5 adds double-click to lock the **Super** button on (below). 1.2.4 removed the Fullscreen button (Termix's plugin frame may not go fullscreen). 1.2.3 made the **Super** button one-shot (below) and removed the 1.2.2 Super remap. 1.2.1 added the **Super** button, and lets you change screen and keyboard while connected. 1.2.0 added screen modes (a private headless screen or one chosen monitor), 4:4:4 colour where your browser can show it, pictures on the clipboard and keyboard layouts other than US. 1.1.0 added a per-host gliff section in Edit Host and a gliff button on host rows. 1.0.0, the first stable release, was tested end to end on Termix against a live Omarchy Hyprland desktop: Check host, Connect, live H.264 video and keyboard and mouse input.

Not tested against a live host yet: gliff-server's CPU encoder (`--video cpu`), hosts behind a jump host, the first connection to a host whose key Termix has not trusted, and the 1.2.0 additions (headless screen, 4:4:4 colour, picture clipboard, keyboard layouts). They follow upstream gliff's own client and are covered by tests.

## What the host needs

- Hyprland, with a session running for the user you log in as (gliff shows that session).
- `gliff-server` installed and on the `PATH` of non-interactive SSH sessions. Use **Check host** to confirm.
- An SSH login saved in Termix for the host, and its host key trusted once (open a terminal to it in Termix if you never have).

## What your browser needs

A browser with WebCodecs H.264 decoding: a recent Chrome, Edge, or Safari, or Firefox 130 or newer. If it is missing, the tab says so.

## Install from the custom registry

As a Termix admin: **Plugins → Registries → Add registry**, paste
`https://raw.githubusercontent.com/mdelgert/termix-gliff-plugin/registry/index.json`, click **Check**,
confirm the key fingerprint is `656af649afc42603`, click **Trust and add**, then install **gliff** from
**Plugins → Browse**. A plugin only updates from the registry it was installed from.

## Turn gliff on for a host

1. Open the host in **Edit Host** and switch to the advanced view. The **gliff** section sits with the SSH settings.
2. Turn on **Enable gliff** and save. Optionally:
   - **Video encoder**: Auto lets gliff-server choose, or GPU or CPU.
   - **Low bandwidth** for slow links (also keeps colour at 4:2:0).
   - **Screen**: **Auto (focused monitor)** shows the monitor in focus, as before. **Private headless screen** gives the session a screen of its own that nobody at the host sees, sized to the gliff tab and resized when the tab changes size (`--headless`). **Specific monitor** shows one monitor; enter its **Monitor name** as Hyprland calls it (`hyprctl monitors` lists them, for example `DP-1` or `HDMI-A-1`).
   - **Keyboard layout**: your keyboard's XKB layout, such as `de`, `fr`, `gb`, `ch(fr)` or `us(intl)`. Leave it empty to type with the remote's own layout.
3. The host's row now shows a gliff button. Click it to open the host's gliff tab and connect straight away.

The button never replaces the host's default connection: clicking the host itself still opens a terminal (or whatever its default is). Clicking the button again while that host's tab is open brings the tab back without reconnecting. A tab restored after a page reload waits for **Connect**.

These choices apply to every session to that host while gliff is on for it, wherever the session was opened. The tab's **Options** can override screen and keyboard for one session. Hosts without gliff turned on still work from the host context menu and the sidebar.

## Open a session

1. Install the plugin. The easiest way is this repo's custom registry (below), so Termix offers updates; Plugins, Install from file, with developer mode on, also works. Using it needs the **Use gliff** permission, which admins and users get by default, and connect access to the host.
2. Click the host's gliff button (hosts with gliff on, see above; this connects at once), choose **Open in gliff** in a host's context menu, or open the gliff tab from the sidebar and pick a host. The sidebar lists hosts with gliff on first, marked (gliff on).
3. Optionally click **Check host** to confirm `gliff-server` is installed.
4. Click **Connect** (the host's gliff button does this for you). The status line goes through Connecting, Starting gliff-server, Negotiating the stream, then Connected.
5. Click the picture to send your keyboard and mouse to the remote. Press **Shift+Escape** to release the keyboard. Switching to another window also lets go of any held keys.
6. Click **Disconnect** when you are done. The remote session ends cleanly.

**Options** has two groups. **Screen and keyboard** applies to this session; change it before Connect, or while connected and the tab reconnects on its own with the new choice:

- **Screen**: Host default (what Edit Host says), the focused monitor, a private headless screen, or a specific monitor by name. A monitor name that is not valid is refused before connecting.
- **Keyboard layout**: Host default, the remote's own layout, or one of the common layouts listed.
  For **Specific monitor**, type the name and press Enter, click **Apply** or leave the field; nothing reconnects while you type or for a name that is not valid.

**Takes effect at once** (no reconnect):

- **Show local pointer** (headless screen only): a headless screen draws the remote pointer into the picture, so your own pointer is hidden over it. Turn this on to see both.
- **Stream statistics** and **Share clipboard** (see Extras).

### Super key

Your own desktop (Hyprland, GNOME and others) usually keeps the Super key before the browser sees it. Use the **Super** button in the toolbar while the stream plays: click it once and it turns solid; Super is now down on the remote. Press your shortcut key straight away (focus stays on the remote desktop): W, Return, Space, 1–9... The remote gets Super + that key, and Super lets go right after it. Shift, Ctrl, Alt or Super pressed first keep it waiting, so Super + Shift + 2 works. Click **Super** again to cancel.

To hold Super across several keys (hop workspaces 1, 2, 3, or close several windows), **double-click** **Super** instead: it shows a lock icon and Super stays down until you click it once more. The tooltip sums it up: click once for one-shot Super, double-click to lock Super on, click again to release.

Either way, Super also lets go on its own when you disconnect, when the stream ends or drops, when the browser window loses focus, on Shift+Escape, or when you click outside the desktop. It works together with a physical Super key: the remote gets one press and one release.

Browser shortcuts such as Ctrl+W still belong to the browser: Termix's plugin frame cannot go fullscreen or lock the keyboard.

Keys are sent by position (evdev key codes). Which character they type depends on the keymap: with a keyboard layout chosen, the tab sends gliff-server an XKB keymap for it (`pc+<layout>+inet(evdev)`, compiled on the host from its own XKB data, as upstream gliff's client does), so keys type what your keyboard says. With none, the remote's own layout decides. Caps Lock and Num Lock follow yours.

The picture is fitted to the tab without scrollbars and snapped to whole screen pixels. Colour is 4:4:4 (Dual420, sharp coloured text) when your browser has WebGL2 and `VideoFrame.copyTo` and gliff-server agrees (not with Low bandwidth, and not with the CPU encoder unless it runs with `--full-chroma`); otherwise 4:2:0. If 4:4:4 cannot be drawn, the tab reconnects once asking for 4:2:0. The stats line shows which one is in use.

If the connection drops or the host reports a setup problem, the tab reconnects on its own with growing waits. It does not reconnect when the versions do not match or when the person at the remote ended the session.

## Extras

- **Stream statistics**: frames per second, bitrate, size, encoder (GPU or CPU), chroma and round trip time.
- **Clipboard**: off by default. Turn on **Share clipboard** in Options, then use **Send my clipboard**, **Get remote clipboard** and **Get remote picture**. Nothing leaves your clipboard until you click, and the remote can only read what you offered.
  - Send offers your clipboard's text and, if the browser lets the page read it, a picture (PNG, JPEG, WebP, GIF or BMP, up to 16 MB).
  - Get remote picture shows the remote's picture with a **Download picture** link. Termix plugins can't put pictures on your clipboard, so download it instead.
  - Files are not transferred.

## Check host

Check host connects over Termix's own SSH connection, as you, and runs one fixed command:

```sh
command -v gliff-server && gliff-server --version
```

It shows the path and version it found, says gliff-server is not installed, or shows why the connection failed. Host key messages are shown as Termix gives them.

## What runs on the host

Connect runs exactly this, with only the options listed below added, each checked and shell-quoted. The host's gliff section in Edit Host adds `--video gpu|cpu`, `--low-bandwidth`, `--headless` or `--output <name>`; stored values are checked again before use, and a screen picked in the tab replaces the host's (never both):

```sh
exec gliff-server --stdio
```

Allowed options: `--output <name>` (letters, digits, `.`, `_`, `-`; `auto` is the focused monitor), `--headless`, `--low-bandwidth`, `--video gpu|cpu`, `--capture auto|dmabuf|shm`, `--bitrate <bps>`. No terminal is allocated. gliff-server's error output is kept (up to 16 KB) to explain failures.

## Permissions and capabilities

The plugin asks Termix for:

- `ui:surface`: the gliff tab.
- `network:serve`: its own route (`GET /plugin-api/gliff/hosts/:hostId/server`) and socket (`/plugin-ws/gliff/session`).
- `hosts:read`: to check you may connect to the host before anything runs.
- `ssh:connect` and `credentials:use`: to run the commands above through Termix's SSH connection with your stored login. Termix writes an audit line for each connection.

Each user can have at most 4 sessions open at once. A session ends when you sign out or your login locks.

## Troubleshooting

- **gliff-server was not found**: install gliff on the host and make sure `gliff-server` is on the `PATH` for non-interactive SSH (not only in interactive shell startup files).
- **Setup error / no Hyprland session**: log in to Hyprland on the host as the same user, then connect again.
- **Host key message**: open a terminal to the host once in Termix to check and trust its key.
- **This browser cannot decode the video**: use a browser with WebCodecs H.264 support (see above).
- **Specific monitor shows the focused one**: check the **Monitor name** against `hyprctl monitors` on the host. A name gliff-server does not know is an error from gliff-server.
- **Keys type the wrong characters**: set **Keyboard layout** to your keyboard's layout (or choose the remote's own layout in Options).
- **Two pointers on a headless screen**: turn off **Show local pointer** in Options.
