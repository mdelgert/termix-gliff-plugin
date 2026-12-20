# Architecture

How the gliff Termix plugin is meant to work, what is verified, and what is still open. Every fact below
names where it came from. Upstream commits read for this document are listed in
[docs/research-notes.md](docs/research-notes.md). When code disagrees with this file, re-check upstream and fix
whichever is wrong.

Status (0.3.0): Phases 1–3 implemented and tested with fakes and hand-derived golden bytes: Check host
(`GET /plugin-api/gliff/hosts/:hostId/server`), the relay (`WS /plugin-ws/gliff/session`,
`src/backend/session.ts`), the protocol (`src/shared/gliff/`) and the WebCodecs player
(`src/frontend/player/`). Not yet run against a live Termix or Hyprland host (PLAN Phase 4). Spike 1
(section 9) and the contracts (section 8, `src/shared/gliff/types.ts`) still describe the design as built.

## 1. Existing-plugin check

Re-verified 2026-12-20:

- GitHub repo search `termix gliff`: 0 results. Repos `gliff` under `Termix-SSH`: 0.
- Issues mentioning `gliff` across `Termix-SSH`: 0. Issues mentioning `termix` in `omacom/gliff`: 0.
- Termix-Registry `official/index.json` (80 plugins) and `community/index.json` (18 plugins): no id or text
  mentions gliff. Nearest neighbours: official `remote-desktop` (RDP/VNC/ARD/RustDesk/Moonlight/Telnet) and
  community `selkies`. The id `gliff` is free in both.

## 2. Termix plugin facts that shape the design

Source: `packages/plugin-sdk/PLUGIN-GUIDE.md` and `src/backend.ts` in
https://github.com/Termix-SSH/Termix (SDK 2.13.1, plugin API 2.9.0), and `develop/*.md` in
https://github.com/Termix-SSH/Docs.

- **Shape.** `manifest.json` + backend `src/backend/index.ts` exporting `activate(ctx)` + frontend
  `src/frontend/index.tsx` exporting `activate(app)`. Required manifest fields: `id, name, version,
description, author, license, engine, category, capabilities` (`schema/manifest.schema.json`). Unknown fields
  are refused. `id` matches `^[a-z][a-z0-9-]{1,39}$`. Categories: Terminal, Files & Transfer, Infrastructure,
  Monitoring, Networking, Access & Security, Productivity. We use `Terminal`, as the official Remote Desktop
  plugin does.
- **Backend process (API 2).** Runs in its own Node process; reaches Termix only through `ctx`; no sockets,
  child processes or workers unless a capability (or `sandbox.workers: true`) grants it; only plain data,
  functions, Buffers, Dates, Maps, Sets and Errors cross to core. 256 MiB memory cap by default, restarted
  after >80% of a core for a minute. Stops after 10 idle minutes but stays up while it has open sockets.
  (PLUGIN-GUIDE "The plugin process (API 2)".)
- **Frontend frames.** On Termix 26.11.2+ the frontend runs in sandboxed iframes (`sandbox="allow-scripts"`,
  opaque origin, no cookies). `app.api`, `app.fetch` and `app.wsUrl` reach only this plugin's routes. Nothing
  in a frame loads from another site; media must come from own assets, `data:` or `blob:` URLs.
  `navigator.clipboard` has `writeText`, `readText` and `read` (pictures and plain text only), and clipboard
  access needs a click in the frame just before. (PLUGIN-GUIDE "Frames (API 2)".)
- **Routes and sockets.** `/plugin-api/<id>/...` and `/plugin-ws/<id>/...` on the main Termix port, both need
  `network:serve`. `ctx.ws.route("/path", (socket, conn) => ...)`; long-lived sockets should check
  `conn.isDataUnlocked()` per message; core closes a socket (1008) within seconds of its login ending. Every
  route and socket needs an `authz.json` entry (`WS /plugin-ws/gliff/...` keys), checked in CI against a real
  core. (`develop/http-and-websockets.md`, PLUGIN-GUIDE "Authorization table".)
- **SSH.** Hard rule 5: never open our own SSH connection. `ctx.ssh.connect(host, opts)` returns
  `{ client, jumpClient, host, dispose }` where `client` is "an ssh2 Client, already ready"
  (`PluginSshConnection` in `src/backend.ts`). `ctx.ssh.exec(host, command, { timeoutMs, maxOutputBytes, stdin })`
  runs one command and returns `{ stdout, stderr, code, truncated, timedOut }`. Both need `ssh:connect` and
  `credentials:use`, run as the acting user and write an audit line. A connection with no terminal refuses an
  untrusted host key with code `HOST_KEY_UNVERIFIED` (or `HOST_KEY_CHANGED`); show that message as is.
  `ctx.ssh.jumpChain` exists for non-SSH services behind bastions (not needed here: gliff rides SSH itself).
- **Workers / WASM.** Heavy backend work goes in worker threads named in `package.json`
  `"termix": { "workers": { ... } }` (and `sandbox.workers: true`); a `.wasm` import yields its bytes.
- **Rules that bite here:** create everything in `activate`; clean up with `ctx.disposables.add` /
  `app.onDispose`; never `process.exit`; no hard-coded UI text; `@openapi` on every route; values in shell
  commands through `shellQuote()` (exported from `@termix-ssh/plugin-sdk/host-scripts`, `dist/host-scripts/text.d.ts`)
  and secrets never in argv; no minified or runtime-downloaded code; no unrequested network calls.

## 3. gliff facts

Source: https://github.com/omacom/gliff (version 0.5.1, MIT).

- **What it is.** A remote desktop for Hyprland that needs only SSH between the machines (README). The native
  client is a GTK4 app; the server captures a Hyprland output and encodes H.264 on the GPU (Vulkan + VA-API),
  with an OpenH264 CPU fallback (`docs/architecture.md` "Data flow").
- **Transport.** The client spawns
  `ssh -T -o Compression=no -o IPQoS=lowdelay [ssh args] [-o StrictHostKeyChecking=accept-new] -- <host> <server_bin> --stdio [server args]`
  (`crates/gliff-transport/src/ssh.rs`, `ssh_command`). `server_bin` defaults to `gliff-server` and can be
  overridden (`--server-bin`). The server serves one client over stdin/stdout; stdout carries the protocol and
  all logs go to stderr. `--stdio` refuses to run when stdout is a terminal, so the exec channel must not
  request a PTY (`crates/gliff-server/src/main.rs`). `--listen` is a dev-only unauthenticated TCP listener
  (loopback unless `--allow-remote`); never use it.
- **Server flags** (`crates/gliff-server/src/main.rs`, `Cli`): `--stdio`, `--output <name|auto>`
  (conflicts with `--headless`), `--headless`, `--instance <sig>`, `--render-node <path>`, `--low-bandwidth`,
  `--bitrate <bps>`, `--video gpu|cpu`, `--full-chroma`, `--capture auto|dmabuf|shm`. The server needs the
  remote user's Hyprland session under `XDG_RUNTIME_DIR` or `/run/user/<uid>` (README).
- **Framing** (`crates/gliff-proto/src/frame.rs`), little-endian:
  `u32 body_len | u32 payload_len | body_len bytes CBOR message | payload_len bytes raw payload`.
  `HEADER_LEN = 8`, `MAX_FRAME_BODY = 1 MiB`, `MAX_PAYLOAD = 64 MiB` per payload,
  `MAX_FRAME_PAYLOAD = 128 MiB` (main + aux keyframe). The header carries the payload length so an unknown
  message can be skipped. The layout never changes across protocol versions.
- **Messages** (`crates/gliff-proto/src/msg.rs`): CBOR `[variant, [field0, field1, ...]]` with numbered
  variants/fields (minicbor). `PROTOCOL_VERSION = 1`; `FEATURES = ["lock-state", "client-repeat"]`.
  Compatibility rules: unknown messages are skipped, new fields are optional, an unknown enum value inside a
  known message fails that message (except lists in `Hello`/`ClientCaps`, which drop unknown values).
  - Client → server: `0 Hello{version, keymap (XKB text, "" = server default), caps: ClientCaps{codecs,
max_width, max_height, chroma (preferred first), features}}`, `1 Resize{width, height, scale}`,
    `2 Key{keycode, pressed}`, `3 PointerMotion{x, y}`, `4 PointerButton{button, pressed}`,
    `5 PointerAxis{axis, value, discrete?, stop}`, `6 FrameAck{frame_id, decoded_at_ms}`, `7 RequestKeyframe`,
    `8 ClipboardOffer`, `9 ClipboardRequest`, `10 ClipboardData`, `11 Ping{t}`, `12 Bye`, `13 ClipboardAck`,
    `14 ClipboardAbort`, `15 Keymap{keymap}`, `16 Pong{t}`, `17 Locks{caps, num}`.
  - Server → client: `0 HelloAck{version, session{headless, output}, outputs[{name, width, height,
scale_milli}], features}`, `1 StreamConfig{codec, chroma, pipeline?, width, height, scale_milli, extradata,
aux_extradata?, view_width, view_height, fps_cap}`, `2 VideoFrame{frame_id, pts_us, keyframe, damage[Rect],
data_len, aux_len}`, `3 CursorShape{id, width, height, hot_x, hot_y, argb_len}`, `4 CursorPos{x, y,
shape_id, visible}`, `5 ClipboardOffer`, `6 ClipboardRequest`, `7 ClipboardData`, `8 Pong{t,
server_now_ms}`, `9 Error{code, message, version?}`, `10 ClipboardAck`, `11 ClipboardAbort`, `12 Ping{t}`.
  - The server sends `Ping` right after `HelloAck`; the client must answer `Pong` before anything else.
  - Error codes: 1 version, 2 no chroma, 3 no codec (1–255 are fatal: do not reconnect), 256 `ERROR_SETUP`
    (may reconnect), 257 `ERROR_ENDED_BY_HOST` (do not auto-reconnect).
  - Enums: `Codec` RawBgra 0, H264 1, H265 2, Av1 3. `ChromaMode` Native444 0, Dual420 1, Single420 2.
    `VideoPipeline` Gpu 0, Cpu 1. `Axis` Vertical 0, Horizontal 1.
- **Negotiation** (`crates/gliff-server/src/session.rs`): the server refuses a client whose `codecs` lacks
  H264 (`ERROR_NO_CODEC`) or whose `chroma` lists neither Dual420 nor Single420 (`ERROR_NO_CHROMA`). A client
  that lists only `Single420` gets Single420; no server flag is needed for that. The CPU tier prefers
  Single420 unless `--full-chroma`.
- **Bitstream.** `extradata` is sent empty: "Parameter sets ride in-band on every keyframe"
  (`session.rs`). So the stream is Annex B H.264 with SPS/PPS in each keyframe, which WebCodecs accepts when
  `VideoDecoderConfig.description` is omitted. The CPU tier converts to/from I420 (4:2:0).
- **Dual420** (`crates/gliff-proto/src/chroma.rs`): AVC444-style but bit-exact (no averaging): main = Y444 +
  even-position chroma as NV12; aux Y = odd chroma rows (U top half, V bottom half); aux UV = odd-column
  chroma. Recombining needs both decoded frames' raw planes.
- **Input.** Keys are evdev keycodes (XKB keycode − 8; `crates/hypr-input/src/lib.rs`,
  `crates/gliff/src/main.rs`). Buttons are evdev `BTN_*` codes (`evdev_button` in `crates/gliff/src/main.rs`).
  Pointer coordinates are in the remote's logical space: stream pixels divided by `scale_milli / 1000`
  (`StreamConfig` docs).
- **Tools.** `gliff-probe` (`crates/gliff-probe`) checks a machine and can act as a headless test client;
  `scripts/e2e.sh` runs an end-to-end test.

## 4. Bridge design

A browser plugin cannot run the native GTK client, and a sandboxed frame cannot open SSH. So the plugin
re-implements the gliff **client** side in the browser and uses the Termix backend as an SSH-to-WebSocket
relay:

```
 Termix frontend frame (sandboxed)             Termix plugin process              Remote host
 ┌─────────────────────────────────┐   WS     ┌───────────────────────────┐  SSH  ┌───────────────────────┐
 │ gliff framing + CBOR (TS)       │◄────────►│ /plugin-ws/gliff/session  │◄─────►│ gliff-server --stdio  │
 │ WebCodecs VideoDecoder (H.264)  │ binary   │  auth, host access check, │ exec  │  (no PTY; stdout =    │
 │ canvas draw, cursor overlay     │ frames   │  byte relay, backpressure │ chan  │   protocol, stderr =  │
 │ key/pointer/wheel → evdev codes │          │  ctx.ssh.connect → exec   │       │   logs)               │
 └─────────────────────────────────┘          └───────────────────────────┘       └───────────────────────┘
```

1. The frame calls `app.wsUrl("/session")`, opens the socket and sends a JSON text message
   `{ type: "open", v: 1, hostId, options }` (`RelayOpen` in `src/shared/gliff/types.ts`).
2. The backend checks `gliff.use`, `ctx.hosts.checkAccess(hostId, "connect")` and `conn.isDataUnlocked()`,
   then `ctx.ssh.connect(hostId, { purpose: "gliff-session", profile: "stream" })` and
   `client.exec(cmd, { pty: false })`
   where `cmd` is `gliff-server --stdio` plus allow-listed flags, each passed through `shellQuote()`.
3. Bytes are relayed both ways. The backend should stay mostly a dumb pipe, but it must at least parse frame
   headers to enforce the size limits and keep WebSocket messages aligned to whole gliff frames (one WS
   binary message per gliff frame makes the frontend simpler and lets the backend drop frames under
   backpressure only at frame boundaries). stderr is collected (capped) for error display.
4. The frame parses messages, sends `Hello`, answers `Ping`, configures a `VideoDecoder` from
   `StreamConfig`, decodes each `VideoFrame`, draws to a canvas, sends `FrameAck` after output, and
   `RequestKeyframe` after decoder errors or dropped frames.
5. Disposal: socket close, plugin deactivate or login end → send `Bye` if possible, close the channel,
   `dispose()` the SSH connection (registered with `ctx.disposables`).

## 5. Design options and trade-offs

**In-browser client vs launching native gliff.** The in-browser client is the only option that works from
any browser and fits the frame sandbox. Launching the native `gliff` from the Termix desktop app
(`ctx.desktop.local`, `desktop:local` capability, high risk) would bypass Termix's SSH pipeline (gliff spawns
its own `ssh`), conflicts with hard rule 5 in spirit, and only works on a Linux desktop with Hyprland. Optional,
low priority, unverified; not planned.

**Dual420 (4:4:4) recombination vs Single420.** Single420 is the first target: advertise
`chroma: [Single420]`, decode one H.264 stream with WebCodecs, draw the `VideoFrame` straight to a canvas.
Coloured text will be softer than in the native client. Dual420 later would need two decoders, access to the
raw NV12 planes of both outputs (`VideoFrame.copyTo` or WebGL texture upload of each plane), and a WebGL
shader port of gliff's recombine, plus BT.709 → RGB conversion done by us. Feasible but costly; revisit after
Single420 works.

**gliff protocol in TypeScript vs gliff-proto compiled to WASM.** TS: small (a hand-rolled CBOR subset, or
an audited npm CBOR library), readable for reviewers, easy to test against fixture bytes; must track upstream
by hand. WASM: exact upstream semantics, but adds a Rust toolchain to the build, ships a binary blob reviewers
must trust (must be built in CI from pinned source, never downloaded), and still needs JS glue. Recommendation:
TypeScript, with fixture tests generated from the real Rust encoder (see PLAN Phase 2).

**Where parsing happens.** Frontend parses everything (backend only reads 8-byte headers) keeps the
plugin process light (256 MiB cap, CPU watchdog). If CPU in the frame becomes an issue, move decode-side work
to a Web Worker inside the frame (unverified that frame CSP allows `blob:` workers; see open questions).

## 6. Security

- **Capabilities, added only when used:** `ui:surface` (tab); `network:serve` (check route, later the
  socket); `ssh:connect` + `credentials:use` (`ctx.ssh.exec` for the check, then the bridge); `hosts:read`
  (`ctx.hosts.checkAccess`, which the SDK documents as needing it: `dist/backend.d.ts` `PluginHosts`, and
  core `src/backend/plugins/ctx-hosts.ts` line 5). Never `credentials:read`,
  `network:sockets`, `process:spawn` or `desktop:local` for the browser path. `ssh:connect` is high risk
  ("run any command on hosts"), so the commands the plugin runs must be fixed strings plus allow-listed,
  validated, shell-quoted flags, and documented.
- **authz.json:** every route and the WS socket, with `resource: { kind: "host", min: "connect" }`, and tests
  for a caller without `gliff.use`.
- **Backend checks:** `ctx.rbac.require("use")`, `ctx.hosts.checkAccess(hostId, "connect")`,
  `ctx.currentActor()` only (never a user id from the request), `conn.isDataUnlocked()` per message.
- **Host keys:** never disable or work around Termix's host key check (gliff's own CLI uses
  `accept-new`; we must not). Surface `HOST_KEY_UNVERIFIED` / `HOST_KEY_CHANGED` to the user as given.
- **No secrets in argv;** server flags only from an allow-list (`--output` name validated against
  `HelloAck.outputs` or a strict pattern, `--bitrate` an integer in range, enums for `--video` and
  `--capture`), each through `shellQuote()`. No free-form `server_bin` from the browser; if a custom path is
  ever supported it is an admin/host setting, validated as an absolute path.
- **Resource limits:** enforce `MAX_FRAME_BODY` and `MAX_PAYLOAD` before buffering; cap concurrent sessions per
  user; cap stderr capture.
- **Clipboard:** off by default or text-only behind an explicit user action; gliff's README warns the remote
  can request advertised clipboard contents without a local paste.
- **No telemetry,** no third-party loads in the frame.

## 7. Open questions (investigate, don't assume)

1. **Answered (spike 1, 2026-12-20): viable.** The API 2 proxied `client` from `ctx.ssh.connect` supports
   `client.exec(cmd, { pty: false }, cb)` with a long-lived binary duplex stream, credit-based backpressure
   end to end, and a separate `stderr` stream. Evidence in section 9. Verified by reading SDK types and core
   source; not yet run against a live Termix (Phase 4 manual test).
2. Which H.264 profile/level the VA-API and OpenH264 encoders emit, to build the WebCodecs `codec` string
   (`avc1.PPCCLL`); parse it from the first SPS rather than guessing. Check `VideoDecoder.isConfigSupported`.
3. Is WebCodecs `VideoDecoder` available inside the sandboxed opaque-origin frame (secure-context rules,
   Permissions-Policy headers on `/plugin-assets/`)? Remote Desktop's RustDesk player suggests yes; confirm on
   a real Termix.
4. Dual420 in the browser: can we get both decoders' planes cheaply and recombine in WebGL at 60 fps? Keep
   Single420 until measured.
5. Keymap: browsers cannot produce XKB keymap text. Sending `keymap: ""` uses the server default; map
   `KeyboardEvent.code` (physical position) to evdev codes so layouts match by position. Is that acceptable
   for non-US users, or do we need generated XKB text?
6. `client-repeat` feature: if advertised, the browser must forward auto-repeat keydowns; decide whether to
   advertise it.
7. Clipboard inside the frame: `readText` needs a fresh click; how to map that onto gliff's offer/request flow.
8. Latency/throughput through the plugin process relay (and through Termix behind a reverse proxy). The
   gliff native client measures and adapts; check that `FrameAck` timing still gives the server's rate
   controller sane numbers.
9. Plugin process idle stop / CPU watchdog behaviour with a long video relay.
10. Whether `gliff-server` is on the non-interactive SSH `PATH` (README notes `--server-bin` for this) and how
    to report "not installed" vs "no Hyprland session" (`ERROR_SETUP`).

## 8. Decisions (Phase 1 and the wave 2 contracts)

- **Tab, not host protocol.** `contributes.protocols` is "connection protocols whose per-host login core
  stores, encrypts, shares and syncs" (`schema/manifest.schema.json`), and `HostProtocolContribution` needs
  a `settingKey` switch and a `defaultPort` (`dist/frontend.d.ts`). gliff has neither its own port nor its
  own login: it rides the host's SSH login. So gliff is one tab type, `gliff` (`reuseByHost`, `hostless`),
  opened from a host action (`registerHostAction`, `kind: "open"`, shown for hosts with SSH on) and the host
  context menu with the host bound, or from the sidebar rail with a host picker (`useHosts`).
- **Check route command** is the fixed string `command -v gliff-server && gliff-server --version`
  (`src/backend/server-check.ts`); one SSH exec, no user input. Only an absolute path counts as installed.
  Answers: 200 `{ installed, path?, version? }`, 400 bad id, 403 no `gliff.use`, 404 no host/no connect
  access (never says which), 409 `HOST_KEY_UNVERIFIED`/`HOST_KEY_CHANGED` with core's message as given,
  502 other SSH failure, 504 timeout. Errors are answered, never thrown, so they don't count against the
  plugin's error budget.
- **Protocol in TypeScript** (not WASM), as recommended in section 5: `src/shared/gliff/types.ts` fixes the
  message types with their CBOR field numbers.
- **Relay contract** (`src/shared/gliff/types.ts`, "WebSocket relay contract"): text WS messages are JSON
  control (`open`/`close` from the client; `status`/`error`/`end` from the backend), binary WS messages are
  exactly one whole gliff frame each, both ways. The backend never parses CBOR; it splits stdout on frame
  headers, enforces `MAX_FRAME_BODY`, `MAX_PAYLOAD` and `RELAY_MAX_FRAME_BYTES` (32 MiB, because a frame is
  held whole in a 256 MiB process), pauses stdout above `RELAY_HIGH_WATER` of `socket.bufferedAmount` and
  drops nothing (gliff's own rate control adapts through `FrameAck`). Close codes 4403/4404 are refusals for
  the authz table; error codes map to close codes in `RELAY_ERROR_CLOSE`.
- **Session options** are an allow-list (`GliffSessionOptions`): `output` (pattern), `headless`,
  `lowBandwidth`, `video`, `capture`, `bitrate` (range). Unknown keys are refused. The binary name is fixed.
- **Work split for wave 2** (no shared files): protocol worker owns `src/shared/gliff/` (except changing
  `types.ts`) and `tests/shared/`; bridge worker owns `src/backend/`, `authz.json`, `tests/backend/`; player
  worker owns `src/frontend/`, `locales/en.json`, `tests/frontend/`. The bridge splits frames with its own
  header-only reader in `src/backend/` (8 bytes, little-endian) so it doesn't wait on the protocol worker;
  the player codes against the function types at the end of `types.ts` (`encodeClientFrame`,
  `decodeServerFrame`, `createClientSession`) and can stub them until the protocol worker lands.
  `tests/shared/` runs as the `gliff:shared` Vitest project (node), added in `vitest.config.ts` because the
  SDK preset only runs `tests/backend` and `tests/frontend`.

## 9. Spike 1: exec streams across the API 2 process boundary

Question: from the plugin process, does `ctx.ssh.connect` + `client.exec("gliff-server --stdio",
{ pty: false })` give a long-lived binary duplex stream with backpressure and separate stderr?

**Result: viable, no workaround needed.** Read in `@termix-ssh/plugin-sdk` 2.13.1 (installed) and
Termix-SSH/Termix `b1b606b7927c24560fac49463da5380912a9a409`:

1. **Types.** `PluginSsh.connect` returns `PluginSshConnection<Client>` whose `client` is "an ssh2 Client,
   already ready" (`node_modules/@termix-ssh/plugin-sdk/dist/backend.d.ts`, `interface PluginSshConnection`).
   `PluginSshProfile` includes `"stream"` ("a long transfer or console"), the profile to use for a session.
2. **Plugin side of the client.** `sshClient(id)` in `src/backend/plugins/sandbox/child/runtime.ts`
   (around line 1540) builds an EventEmitter stand-in whose `exec(command, options, cb)` calls core with
   `"ssh.exec"` and hands the callback `sshChannel(value)`. `shell`, `sftp`, `forwardOut`/`forwardIn` are
   proxied the same way, so `exec` is a first-class, supported path, not an accident.
3. **Core side.** `src/backend/plugins/sandbox/bridge.ts`: `endpoint.handle("ssh.exec", ...)` (line ~1130)
   calls `openChannel(id, "exec", [command, plainObject(options)])` (line ~2028), which runs the real ssh2
   `client.exec(command, options, cb)` in core and opens **two stream ports**: `out` (channel stdout, and
   the plugin's writes on it go to channel stdin) and `errPort` (channel `stderr`). Exit code and signal
   travel as the end metadata of `out`. The ssh2 client stays in core ("the ssh2 client stays in core. The
   child gets a handle and asks for channels by name; data moves on credit based streams").
4. **PTY.** The options object is passed to ssh2 unchanged; ssh2 requests a PTY only when `options.pty` is
   truthy, so `{ pty: false }` (or `{}`) gives the no-PTY channel `gliff-server --stdio` requires.
5. **Binary safety.** Stream chunks are `Uint8Array`s carried by structured clone and turned back into
   `Buffer`s (`asBuffers` in `src/backend/plugins/sandbox/rpc.ts`); nothing is decoded as text.
6. **Backpressure, both directions.** `StreamPort` (`rpc.ts`) is credit based with
   `STREAM_WINDOW = 256 * 1024`: a sender stops writing when it runs out of credit, and the receiver grants
   credit only as its consumer takes data (`push()` true, else owed until `_read`). In core, `pump()`
   (`bridge.ts` line ~2491) pauses the ssh2 stdout/stderr streams when the port's write returns false, so
   the SSH channel window closes and gliff-server blocks on its stdout. For stdin, core pauses `out` when
   `stream.write` returns false and resumes on `drain`. On the plugin side the channel is a `StreamPort`
   (a Node Duplex) with `.stderr`, `setWindow`, `signal`, `close`, an `exit` event and ssh2-style
   `close(code, signal)` (`sshChannel` in `runtime.ts`, around line 1646).
7. **WebSocket side.** The plugin's socket (`src/backend/plugins/sandbox/child/socket.ts`) keeps binary vs
   text (`{ d, b: binary }`), exposes `bufferedAmount` (bytes not yet credited by core) and `pause()`/
   `resume()`, so the relay can stop reading stdout while the browser lags.
8. **Lifetime.** The supervisor's `busyReason()` (`src/backend/plugins/sandbox/supervisor.ts`, around
   line 664) keeps the process up while it has client sockets open, so a session isn't cut by the
   10-minute idle stop.

Remaining risks (measure in Phase 4, not blockers): throughput and CPU of copying video through two IPC
hops (core ⇄ plugin process ⇄ core) against the 80%-of-a-core watchdog; memory with whole-frame buffering
(capped by `RELAY_MAX_FRAME_BYTES`); `ctx.ssh.connect` connections are disposed on deactivate, and core
closes the socket with 1008 when the login ends, which the relay must treat as a normal teardown.
