gliff for Termix opens a [gliff](https://github.com/omacom/gliff) remote desktop session (a Hyprland desktop streamed over SSH) to one of your Termix hosts, right in the browser.

## Status

Version 1.1.0 adds a per-host gliff section in Edit Host and a gliff button on host rows. 1.0.0, the first stable release, was tested end to end on Termix against a live Omarchy Hyprland desktop: Check host, Connect, live H.264 video and keyboard and mouse input.

Not tested yet: gliff-server's CPU encoder (`--video cpu`), hosts behind a jump host, and the first connection to a host whose key Termix has not trusted. Keys are sent by position (see below), so non-US layouts may need care. Colour is 4:2:0; gliff's sharper 4:4:4 mode is not supported yet.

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
2. Turn on **Enable gliff** and save. Optionally pick a **Video encoder** (Auto lets gliff-server choose, or GPU or CPU) and turn on **Low bandwidth** for slow links.
3. The host's row now shows a gliff button. Click it to open the host's gliff tab and connect straight away.

The button never replaces the host's default connection: clicking the host itself still opens a terminal (or whatever its default is). Clicking the button again while that host's tab is open brings the tab back without reconnecting. A tab restored after a page reload waits for **Connect**.

The video encoder and low bandwidth choices apply to every session to that host while gliff is on for it, wherever the session was opened. Hosts without gliff turned on still work from the host context menu and the sidebar.

## Open a session

1. Install the plugin. The easiest way is this repo's custom registry (below), so Termix offers updates; Plugins, Install from file, with developer mode on, also works. Using it needs the **Use gliff** permission, which admins and users get by default, and connect access to the host.
2. Click the host's gliff button (hosts with gliff on, see above; this connects at once), choose **Open in gliff** in a host's context menu, or open the gliff tab from the sidebar and pick a host. The sidebar lists hosts with gliff on first, marked (gliff on).
3. Optionally click **Check host** to confirm `gliff-server` is installed.
4. Click **Connect** (the host's gliff button does this for you). The status line goes through Connecting, Starting gliff-server, Negotiating the stream, then Connected.
5. Click the picture to send your keyboard and mouse to the remote. Press **Shift+Escape** to release the keyboard.
6. Click **Disconnect** when you are done. The remote session ends cleanly.

Keys are sent by position, as on a US layout; the remote's own keyboard layout decides what they type. Caps Lock and Num Lock follow yours.

If the connection drops or the host reports a setup problem, the tab reconnects on its own with growing waits. It does not reconnect when the versions do not match or when the person at the remote ended the session.

## Extras

- **Stream statistics**: frames per second, bitrate, size, encoder (GPU or CPU), chroma and round trip time.
- **Text clipboard**: off by default. Turn on **Share text clipboard**, then use **Send my clipboard** and **Get remote clipboard**. Nothing leaves your clipboard until you click, and the remote can only read text you offered.

## Check host

Check host connects over Termix's own SSH connection, as you, and runs one fixed command:

```sh
command -v gliff-server && gliff-server --version
```

It shows the path and version it found, says gliff-server is not installed, or shows why the connection failed. Host key messages are shown as Termix gives them.

## What runs on the host

Connect runs exactly this, with only the options listed below added, each checked and shell-quoted. The host's gliff section in Edit Host adds `--video gpu|cpu` and `--low-bandwidth`; stored values are checked again before use:

```sh
exec gliff-server --stdio
```

Allowed options: `--output <name>`, `--headless`, `--low-bandwidth`, `--video gpu|cpu`, `--capture auto|dmabuf|shm`, `--bitrate <bps>`. No terminal is allocated. gliff-server's error output is kept (up to 16 KB) to explain failures.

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
