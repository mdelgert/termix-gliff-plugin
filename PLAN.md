# Plan

Pick the first unchecked task in the lowest unfinished phase. Do one task per branch/PR, tick it here in the
same PR, and run the checks in AGENTS.md "Before finishing any task". Read [ARCHITECTURE.md](ARCHITECTURE.md)
first. Each task should leave the plugin passing every check.

## Phase 0: Project scaffold

- [x] Copy Termix-Plugin-Template (workflows, husky, commitlint, prettier, tsconfig, vitest, LICENSE, authz.json,
      locales, docs) and set the identity: id `gliff`, package `termix-plugin-gliff`, version 0.1.0
- [x] Replace the hello-world example with a placeholder tab; drop the example table, routes, setting and
      operations; capabilities reduced to `ui:surface`
- [x] `npm test`, `typecheck`, `build`, `validate`, `format:check`, `migrations --check` pass
- [x] AGENTS.md, ARCHITECTURE.md, PLAN.md, README.md, docs/research-notes.md written

## Phase 1: Minimal valid plugin

- [x] Re-run every check from a clean `npm ci`; confirm CI (`.github/workflows/ci.yml`) passes on GitHub once
      the repo is pushed
- [x] Decide tab vs host protocol: try `contributes.protocols` + `app.registerHostProtocol({ id: "gliff", ... })`
      the way Plugin-Remote-Desktop does (`src/frontend/index.tsx`), so a host can be opened "with gliff";
      keep the rail tab only if protocols don't fit (gliff rides the host's SSH login, it has no port of its own).
      Decided: a host-bound tab plus the rail tab with a host picker, not a protocol (ARCHITECTURE.md §8)
- [x] Session tab shell (UI only, no network): host picker or host-bound tab, connect button, status line,
      empty canvas area; all strings in `locales/en.json`; frame tests (`checkFrameApp`, `checkFrameViews`) pass
- [x] Add `network:serve`, `ssh:connect`, `credentials:use` to the manifest (CHANGELOG `### Added` notes why);
      also `hosts:read`, which `ctx.hosts.checkAccess` needs
- [x] Backend route `GET /plugin-api/gliff/hosts/:hostId/server` that reports whether `gliff-server` exists:
      `ctx.ssh.exec(hostId, "command -v gliff-server", { timeoutMs: 10000, maxOutputBytes: 4096 })` (a fixed
      string; if a path ever becomes configurable, pass it through `shellQuote()`); answers
      `{ installed, path?, version? }` (optionally `gliff-server --version`); maps `HOST_KEY_UNVERIFIED` /
      `HOST_KEY_CHANGED` to a clear 409 with the core message
- [x] That route: `ctx.rbac.require("use")`, `ctx.hosts.checkAccess(hostId, "connect")`, `@openapi` block,
      `authz.json` entry (`resource: { kind: "host", min: "connect" }`), tests with `createMockCtx` including:
      no permission → 403, no host access → 403/404, installed, not installed, SSH error
- [x] Frontend: "Check host" button calling the route; localized result and error messages; tests
- [x] Update docs/index.md, README status, AGENTS.md "About this plugin"; bump to 0.2.0 on a `dev-0.2.0` branch
      (bumped on `main`: nothing is released yet and the lead's wave plan keeps pre-release work on `main`;
      cut `dev-0.2.0` from `main` when releasing)

## Phase 2: SSH / gliff-server connection and bridge

- [x] Spike (answer ARCHITECTURE open question 1): from the plugin process, `ctx.ssh.connect` then
      `client.exec("gliff-server --stdio", { pty: false })`; confirm a binary duplex stream with backpressure
      and separate stderr works across the API 2 boundary. Record the result in ARCHITECTURE.md
      (viable, from SDK types and core source: ARCHITECTURE.md §9; live run still due in Phase 4)
- [x] Decide TS vs WASM for the protocol (default: TS) and record the decision in ARCHITECTURE.md
- [x] Shared contracts in `src/shared/gliff/types.ts`: protocol v1 message types, relay WS contract, session
      options, status/error codes, and the function signatures the protocol worker exports
- [x] `src/shared/gliff/frame.ts`: header encode/decode, incremental reader over chunked input,
      `MAX_FRAME_BODY` / `MAX_PAYLOAD` / `MAX_FRAME_PAYLOAD` enforcement; unit tests incl. split and oversized
      frames
- [x] `src/shared/gliff/cbor.ts`: minimal CBOR encode/decode for the types gliff uses (uint, negative int,
      bytes, text, array, null, bool, float32/64), or an audited npm dependency (check lockfile rules); tests
- [x] `src/shared/gliff/messages.ts`: typed `ClientMsg` / `ServerMsg` for protocol v1 from
      `crates/gliff-proto/src/msg.rs`, skipping unknown messages and handling optional fields like upstream
- [ ] Golden fixtures: generate frames with the real Rust encoder (a tiny test binary or `gliff-probe`
      capture, run outside this repo) and commit them under `tests/fixtures/` with the upstream SHA; decode
      tests against them. **Partly done:** `tests/fixtures/golden.ts` holds frames derived by hand from
      upstream's minicbor layout (gliff `09b7686`), written independently of the encoder; capturing them from
      the real Rust encoder still needs a Rust toolchain (or a `gliff-probe` capture in Phase 4)
- [x] Handshake logic (pure, testable): send `Hello{version 1, keymap "", caps{codecs [H264], max size,
chroma [Single420], features []}}`; handle `HelloAck`, answer `Ping` with `Pong` first, read
      `StreamConfig`; map `Error` codes (fatal 1–255, 256 retry, 257 ended by host)
- [x] Socket `WS /plugin-ws/gliff/session` via `ctx.ws.route`: auth + `checkAccess(hostId, "connect")` +
      `conn.isDataUnlocked()` per message; open the exec channel with allow-listed, shell-quoted flags
      (`--output`, `--headless`, `--low-bandwidth`, `--video`, `--capture`, `--bitrate`); relay whole gliff
      frames; capped stderr; `@openapi`-style docs comment; `authz.json` WS entry
- [x] Cleanup: socket close / deactivate / login end → `Bye`, close channel, `dispose()`; registered with
      `ctx.disposables`; per-user session cap; tests for each path
- [x] Backend tests with a fake exec stream replaying fixture frames (`tests/backend/e2e.test.ts`: real
      player + protocol ⇄ real relay ⇄ golden server bytes split into 7-byte stdout chunks)

## Phase 3: Video, input and UI

- [x] WebCodecs: parse SPS for the `avc1.*` codec string, `VideoDecoder.isConfigSupported`,
      `optimizeForLatency`; decode Annex B `VideoFrame` payloads; draw to canvas; "unsupported browser" message
- [x] `FrameAck` after each decoded output; `RequestKeyframe` after decode errors or queue overflow (see
      Remote Desktop `rustdesk-video.ts` for the drop-until-keyframe pattern)
- [x] Chroma strategy: ship Single420 (done; the client advertises only Single420). Dual420 WebGL recombine
      stays a separate, unscheduled investigation
- [x] Resize: `Resize{width, height, scale}` from the canvas size and `devicePixelRatio` (headless mode);
      letterbox for mirrored outputs using `view_width/view_height`
- [x] Keyboard: `KeyboardEvent.code` → evdev keycode table (tested), focus capture, a release-hotkey,
      `Locks` when the server lists `lock-state`
- [x] Pointer: motion in logical coordinates (`scale_milli`), buttons → evdev `BTN_*`, wheel → `PointerAxis`
      (discrete + stop)
- [x] Cursor: `CursorShape` ARGB → `ImageData`/CSS cursor cache, `CursorPos` overlay
- [x] Reconnect with backoff on non-fatal errors and socket drops; never on 1–255 or 257
- [x] Text clipboard both ways behind a user action (offer/request/data/ack), off by default; respect frame
      clipboard rules
- [x] Stats overlay (fps, bitrate, pipeline, chroma, RTT from Ping/Pong)
- [x] Error messages for: gliff-server missing, `ERROR_SETUP` (no Hyprland session), version mismatch,
      `HOST_KEY_UNVERIFIED` / `HOST_KEY_CHANGED` (shown as core sends them), decoder unsupported

## Phase 4: Packaging, tests and release

- [x] `npm run pack` → `gliff-<version>.tmxplug`; install on a Termix dev server (0.3.0 installed on a
      Termix Docker server)
- [x] Manual test against a real Hyprland host with gliff-server: passed on 0.3.0 against an Omarchy
      Hyprland desktop (GPU encoder, direct SSH, trusted host key): Check host, Connect, live WebCodecs H.264
      video, keyboard and mouse
- [x] Run the authz table (the CI `authz` job runs it against a real core on every push; green)
- [x] Complete `docs/` (index, setup on the remote host, troubleshooting), README, CHANGELOG
- [x] Make the repo public
- [x] Release workflow stable run from `dev-1.0.0` (1.0.0)
- [ ] Community registry submission (`community/plugins/gliff.json`, see AGENTS.md) — do not submit without
      Matthew's explicit approval

## Phase 5: after 1.0

- [ ] Manual tests not yet done: `--video cpu`, a host behind a jump host, a host whose key is not trusted
      yet (expect core's `HOST_KEY_UNVERIFIED` message), Termix behind a reverse proxy
- [ ] Golden fixtures captured from the real Rust encoder or a `gliff-probe` capture (today's are hand-derived)
- [x] Non-US keyboard layouts: 1.2.0 sends an XKB keymap for a chosen layout in Hello (live test still due)
- [x] Dual420 (4:4:4) WebGL recombine (1.2.0; falls back to Single420; live test still due)
- [x] Screen modes: per-host and per-session focused / headless / named monitor (1.2.0)
- [x] Clipboard pictures both ways (1.2.0; remote pictures as a download). Clipboard files: not planned
      (plugin frames have no file access)
- [ ] Live tests of 1.2.0: `--headless` with resize, `--output <name>`, Dual420 on the GPU tier, a `de`
      keymap, picture clipboard with a Wayland app
- [ ] Check `FrameAck` timing (sent on decoder output; upstream acks on submit) against gliff's rate control
- [ ] Turn on immutable releases in the repo settings, if not already on
