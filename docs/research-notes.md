# Research notes

Upstream sources the 0.1.0 docs (AGENTS.md, ARCHITECTURE.md, PLAN.md) were checked against on 2026-12-20.
Re-check against newer commits before relying on a detail.

| Repo                                                                                      | Commit                                     | Commit date | Read                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------- | ------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Termix-SSH/Termix-Plugin-Template](https://github.com/Termix-SSH/Termix-Plugin-Template) | `e5421888d53488c7e2bdc3ce6df22e4b56ba15a3` | 2026-12-13  | whole repo (scaffold source)                                                                                                                                                                                                       |
| [Termix-SSH/Termix](https://github.com/Termix-SSH/Termix)                                 | `b1b606b7927c24560fac49463da5380912a9a409` | 2026-12-11  | `packages/plugin-sdk/PLUGIN-GUIDE.md`, `schema/manifest.schema.json`, `src/backend.ts`, `scripts/authz/authz.schema.json`                                                                                                          |
| [Termix-SSH/Termix-Registry](https://github.com/Termix-SSH/Termix-Registry)               | `86d982e1f7507cd14c86f7081fa2e3c7f9cbf2cc` | 2026-12-20  | `CONTRIBUTING.md`, `community/index.json`, `official/index.json`, `community-submission-schema.json`                                                                                                                               |
| [Termix-SSH/Docs](https://github.com/Termix-SSH/Docs)                                     | `5e2d82767fababe0b032a87a77e6f1edf932832e` | 2026-12-20  | `develop/community-registry.md`, `releasing.md`, `manifest.md`, `http-and-websockets.md`                                                                                                                                           |
| [Termix-SSH/Plugin-Remote-Desktop](https://github.com/Termix-SSH/Plugin-Remote-Desktop)   | `c03bf1b3c55fb6d28a78252cd34df5ec6337ff91` | 2026-12-13  | `manifest.json` (`contributes.protocols`), `src/frontend/rustdesk-video.ts`, `src/frontend/index.tsx`                                                                                                                              |
| [omacom/gliff](https://github.com/omacom/gliff)                                           | `09b7686aaa3015b0e3f14d027a11111f3de74e59` | 2026-12-17  | `README.md`, `docs/architecture.md`, `crates/gliff-proto/src/{frame.rs,msg.rs,cbor.rs,chroma.rs}`, `crates/gliff-transport/src/ssh.rs`, `crates/gliff-server/src/{main.rs,session.rs}`, `crates/hypr-input/src/{lib.rs,keymap.rs}` |

Versions seen: `@termix-ssh/plugin-sdk` 2.13.1 (plugin API 2.9.0); gliff workspace 0.5.1 (MIT).

## Findings that differ from the original project brief

- `ssh.rs` also adds `-o StrictHostKeyChecking=accept-new` when the user's ssh config leaves host key checking
  at its default, and runs a configurable `server_bin` (default `gliff-server`). The plugin must not copy
  `accept-new`; Termix's own host key checks apply.
- `--connect` is a dev flag of the `gliff` client, not of `gliff-server`. The server has `--listen` (dev,
  unauthenticated, loopback unless `--allow-remote`).
- `MAX_FRAME_PAYLOAD` (128 MiB, main + aux keyframe) exists alongside `MAX_PAYLOAD` (64 MiB per payload).
- `--stdio` refuses to run when stdout is a terminal, so the exec channel must not request a PTY.
- A client advertising only `Single420` is served Single420 by the server (`session.rs`); `--low-bandwidth`
  is not needed for that. The server requires H264 in `codecs` and Dual420 or Single420 in `chroma`.
- `extradata` is sent empty; SPS/PPS ride in-band on every keyframe (Annex B).
- `ServerMsg` also has `ClipboardAck` 10, `ClipboardAbort` 11 and `Ping` 12; `StreamConfig` has
  `view_width`, `view_height` and `fps_cap`.
- The plugin template's `npm run validate` checks `dist/`, so it must run after `npm run build`.
- PLUGIN-GUIDE's "What a plugin is" section still says the frontend runs "in the same page as Termix" and
  "There is no sandbox", while its "Frames (API 2)" and "The plugin process (API 2)" sections describe
  sandboxed frames and a separate plugin process for Termix 26.11.2+. These docs follow the API 2 sections.
- `ssh:connect` with an API 2 process: the guide documents `forwardOut` streams on the proxied client but not
  long-lived `exec` streams; flagged as open question 1 in ARCHITECTURE.md. Answered 2026-12-20 (viable) from
  Termix `b1b606b7927c24560fac49463da5380912a9a409`: `src/backend/plugins/sandbox/{bridge.ts,rpc.ts,
supervisor.ts,transport-bridge.ts}`, `src/backend/plugins/sandbox/child/{runtime.ts,port-stream.ts,socket.ts}`,
  `src/backend/plugins/ctx-hosts.ts`, `scripts/authz/{authz.schema.json,lib/rules.mjs}`; see ARCHITECTURE.md §9.
- `ctx.hosts.checkAccess` needs `hosts:read` (SDK `dist/backend.d.ts` `PluginHosts`; core `ctx-hosts.ts`).
- `gliff-server --version` exists (clap `#[command(version)]` in `crates/gliff-server/src/main.rs`).

## Existing-plugin check (re-run 2026-12-20)

`gh search repos "termix gliff"`: 0. `gh search repos gliff --owner Termix-SSH`: 0. `gh search issues gliff
--owner Termix-SSH`: 0. `gh search issues termix --repo omacom/gliff`: 0. Registry indexes: 80 official,
18 community, none gliff.

## Protocol implementation (`src/shared/gliff/`, Wave 2)

Written against omacom/gliff `09b7686aaa3015b0e3f14d027a11111f3de74e59` (`crates/gliff-proto/src/{frame.rs,msg.rs,
clipboard.rs,cbor.rs}`, plus `crates/gliff-transport/src/lib.rs` for how unknown messages are skipped). Re-read
these files before changing `frame.ts`, `cbor.ts`, `messages.ts` or `handshake.ts` against a newer upstream
commit, and update the SHA here.

- Wire shape: a message is `[variant, [fields...]]`; a unit variant is `[variant, []]`; `None` is CBOR null; an
  `index_only` enum is a bare unsigned integer; a `ClipboardItem` is `[0, [mime]]` or `[1, [index]]`.
- Compatibility rules mirrored: an unknown message variant is skipped (its payload is skipped by the header);
  extra trailing fields are ignored; a missing trailing optional field is absent; an unknown enum value inside a
  known message fails that message, except the optional `pipeline` (read as absent) and the `Hello` codec /
  chroma lists (unknown entries dropped).
- Golden fixtures (`tests/fixtures/golden.ts`) were derived by hand from minicbor's layout, not produced by the
  upstream binary (no Rust toolchain was available). If a real capture or a `cargo test` dump becomes available,
  add it next to them.
- Deliberately stricter than upstream: a `VideoFrame`, `CursorShape` or `ClipboardData` whose frame payload
  length differs from the length the message declares is reported as an error instead of being sliced.

## 1.2.0 (screen modes, Dual420, clipboard pictures, keymaps)

Re-read omacom/gliff at `09b7686aaa3015b0e3f14d027a11111f3de74e59` (unchanged since 1.0) on 2026-12-20:
`crates/gliff-server/src/{main.rs,session.rs}`, `crates/gliff-proto/src/{chroma.rs,clipboard.rs,msg.rs}` and
the client (`crates/gliff-client`).

- Server flags: `--output <name|auto>` conflicts with `--headless`; `--low-bandwidth` forces Single420;
  `--full-chroma` lets the CPU tier send Dual420. `--show-local-pointer` is a client-only flag.
- Chroma: the server picks Dual420 when the Hello advertises it, unless low bandwidth or the CPU tier without
  `--full-chroma`; it may drop to Single420 mid-session with a new StreamConfig when the client also lists
  Single420. The client advertises `[Dual420, Single420]` and builds an aux decoder only for Dual420.
- `chroma.rs` layout (W, H even): main Y = Y444, main UV = U/V at (2y, 2x); aux Y top half = U444 odd rows,
  bottom half = V444 odd rows; aux UV = U/V at (2y, 2x+1). Colour is BT.709 limited range. The test port of
  `split_yuv444` in `tests/frontend/player/dual420.test.ts` follows this.
- Headless: the compositor draws the cursor into the frames, so the client hides its local pointer unless
  `--show-local-pointer`. For mirrored outputs an empty or missing cursor shape shows the default pointer.
- Keymap: the client sends XKB keymap text in Hello; the server compiles it with xkbcommon (includes are
  resolved from the host's XKB data). The plugin sends
  `xkb_keymap { keycodes "evdev+aliases(qwerty)"; types/compat "complete"; symbols "pc+<layout>+inet(evdev)";
geometry "pc(pc105)" }` for a checked layout name, else "".
- Clipboard: offers list MIME types and files; requests name a MIME type or a file index. The plugin serves and
  fetches text and pictures (PNG, JPEG, WebP, GIF, BMP); files are not transferred (no file system access from
  a plugin frame, and a picture can't be written to the local clipboard there, so it is offered as a download).
