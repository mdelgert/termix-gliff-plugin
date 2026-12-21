# AGENTS.md

This repo is a [Termix](https://github.com/Termix-SSH/Termix) plugin. These notes are for AI coding tools.

## Read first

Before changing anything, read `node_modules/@termix-ssh/plugin-sdk/PLUGIN-GUIDE.md`. It covers the
manifest, backend, database, frontend, UI, testing, releasing and submitting to the community registry,
and it matches the SDK version installed here. If it is missing, run `npm install`. If it is still missing,
the SDK is older than 1.0.6: run `npm install -D @termix-ssh/plugin-sdk@latest` or read
https://docs.termix.site/develop instead.

If the guide and the SDK's TypeScript types disagree, the types are right.

## First time setup

If `manifest.json` still has the id `hello-world`, this plugin was just made from the template. Ask the
user for the plugin's id, name and description, then:

1. In `manifest.json`, set `id`, `name`, `description`, `author`, `repository`, `docs`, `category`,
   `icon` and `features`. The id is lowercase with dashes and can't change after the first release.
2. Rename every `hello-world`, `hello_world` and `Hello World` to match: `package.json`,
   `locales/en.json`, the index name in `src/backend/tables.ts`, the API paths in `src/backend/routes.ts`,
   the tab id in `src/frontend/index.tsx`, the tests, `docs/index.md`, `CONTRIBUTING.md` and `README.md`.
3. Delete `migrations/` and run `npm run migrations` so the tables use the new id.
4. Replace the example notes feature with the real one, and fill in "About this plugin" below.

## Commands

```bash
npm run build        # bundle into dist/
npm test             # run the tests
npm run typecheck    # type check
npm run validate     # check manifest.json, migrations, changelog and docs
npm run migrations   # write migrations after changing src/backend/tables.ts
npm run pack         # write <id>-<version>.tmxplug
npm run format       # format with Prettier
```

`npx termix-plugin dev --server <url> --key <tmx_...>` installs the plugin on a Termix server with
developer mode on and reinstalls it on every save. Don't start it unless the user asks.

## The plugin process

The backend runs in its own Node process (plugin API 2). It reaches Termix only through `ctx`, can read only
its own folder and opens no sockets or child processes unless a capability grants it. List every
`ctx.schedule.every` id, `ctx.events.on` topic and `ctx.registry.provide` key in the manifest's `sandbox`
block, await `services.get` and `registry.consume`, and pass only plain data to `ctx`. The tests run with
`createMockCtx({ sandbox: true })`, which applies the same rules. The guide's "The plugin process" section
has the details.

The frontend runs in a sandboxed frame that reaches only its own routes. `tests/frontend/frame.test.ts`
(`checkFrameApp`) and `frame-views.test.ts` (`checkFrameViews`) fail when the plugin registers or reads
something a frame can't. Keep both; the guide's "Frames" section has the rules.

## Actions

Declare what the plugin can do in `contributes.operations` and register each handler with `ctx.operations.register` (see `src/backend/operations.ts`). Every surface then finds it on its own: Operations Center, Automations, the CLI, the phone app and the command palette. Read the Operations section of PLUGIN-GUIDE.md before adding one.

## Layouts and themes

A plugin can also be a layout (`contributes.layouts`, capability `ui:layout`, `app.registerLayout` in the
frontend, shell state from `useShell()`) or add themes (`contributes.themes`, capability `ui:theme`, one CSS
file per theme scoped under `.<id>`). A theme only plugin has no `src/`: just `manifest.json`, `themes/*.css`,
`locales/` and a test that runs `validateThemeCss()`. The guide's "Layouts and themes" section has the rules.

## Done means

- `npm test`, `npm run typecheck`, `npm run validate`, `npm run build` and `npm run format:check` pass
- `npx termix-plugin migrations --check` passes
- New UI text is in `locales/en.json`, new routes have an `@openapi` block and a test
- New routes and sockets have an entry in `authz.json` (the guide's "Authorization table" section)
- `docs/` and the section below still match what the plugin does
- User facing changes are in `CHANGELOG.md` under the version they ship in

## About this plugin

Keep this section current when the plugin changes: what it does, how it is put together, decisions that
aren't obvious from the code, and anything that has bitten you before.

- What it does (1.2.5): one tab type `gliff` behind `gliff.use`, opened from a host action / host context
  menu (host-bound) or the rail (host picker). Per host: `contributes.settings.host` (enableKey
  `enableGliff`, fields `video` auto/gpu/cpu and `lowBandwidth`; keys and parsing in
  `src/shared/gliff/host-settings.ts`). Hosts with it on get the `gliff-connect` host action (kind `connect`,
  priority 20 so it never becomes the default, `tray: true` = the row button); its `run` opens the tab with
  `data.autoConnect.at`, which the tab honours once and only while under 60 s old (tab data survives reloads;
  `src/frontend/auto-connect.ts`). Other SSH hosts keep the 1.0 `gliff` open action (no row button). The
  backend reads the host's `video`/`lowBandwidth` with `ctx.settings.getHost` and merges them under the
  browser's options (`src/backend/host-settings.ts`); no capability needed. 1.2.0 adds host fields `screen`
  (focused/headless/output), `outputName` and `keyboardLayout`; the backend turns screen into `--headless` /
  `--output` (`screenOptions`), and `mergeSessionOptions` drops the host's screen when the browser picks one
  (`output: "auto"` = focused) so the two never conflict. The tab's Options panel picks per-session screen and
  keyboard (`src/frontend/launch.ts` `planLaunch`); the keymap is XKB text sent in Hello, never on the command
  line. Dual420 is advertised only when `dualRenderingSupported()` (WebGL2 + `VideoFrame.copyTo`); `DualPairer`
  (`player/dual420.ts`) pairs main/aux pictures by frame id and `player/dual-renderer.ts` recombines them in a
  shader; any render failure calls `GliffSession.fallBackToSingle420()` (reconnect once with Single420).
  Clipboard pictures: local→remote via `navigator.clipboard.read()` (`src/frontend/clipboard-local.ts`),
  remote→local only as a download (frames can't write pictures to the clipboard). Headless hides the local
  pointer unless "Show local pointer" (localStorage `gliff.showLocalPointer`). 1.2.1: `InputController`
  holds remote keys by source (a `KeyboardEvent.code` or the toolbar latch) with a count per evdev key, so
  physical Super and the toolbar's one-shot Super (`setSuperLatch`; 1.2.3: let go after the first
  non-modifier key's release, modifiers keep it armed; 1.2.5: `setSuperLock` locks it, the tab maps a click's
  `detail >= 2` to lock so the first click's one-shot becomes the lock without a second press) share KEY_LEFTMETA. The 1.2.1/1.2.2 Super remap was
  removed in 1.2.3 (Right Ctrl/Alt/Menu clash with Ctrl+W and Omarchy bindings); the tab clears its old
  localStorage keys (`src/frontend/retired-settings.ts` `forgetRetiredSettings`). 1.2.3's Fullscreen button
  (with `navigator.keyboard.lock()`) was removed in 1.2.4: Termix's sandboxed plugin frame refuses
  `requestFullscreen()`, so don't add it back unless Termix grants the frame `allow="fullscreen"`; `releaseAll` (window/canvas blur, detach, leaving
  `streaming`, Disconnect) also drops the latch. The Super button keeps focus on the canvas
  (`onMouseDown` preventDefault + refocus). Screen/keyboard changes while active call `applyLive`, which
  reconnects only when the planned options/keymap differ from the running session's (`launchKey`). **Check host** calls `GET /plugin-api/gliff/hosts/:hostId/server`
  (fixed command `command -v gliff-server && gliff-server --version`, `src/backend/server-check.ts`).
  **Connect** opens `WS /plugin-ws/gliff/session` (`src/backend/session.ts`), which runs
  `exec 'gliff-server' '--stdio' <allow-listed flags>` with no PTY and relays whole gliff frames; the
  player in `src/frontend/player/` drives the handshake (`src/shared/gliff/handshake.ts`), decodes H.264
  with WebCodecs and sends input. Live-tested on 0.3.0 (Termix Docker + Omarchy Hyprland, GPU encoder,
  direct SSH); untested paths are in PLAN.md Phase 5.
- Layout: `src/shared/gliff/` protocol (cbor, frame, messages, handshake; no Termix/DOM imports),
  `src/backend/` (check route, relay, its own header-only `frame-splitter.ts`, `session-options.ts`),
  `src/frontend/` (tab, `protocol.ts` = the only import of the shared codec, `runtime.ts` = this frame's
  `app` for `wsUrl`, `player/*`). `tests/shared/` runs as the `gliff:shared` Vitest project.
- `tests/backend/e2e.test.ts` joins the real player + protocol to the real relay with golden server bytes;
  keep it green when touching any side. Frontend tab tests stub `protocol.ts` (`tests/frontend/stub-protocol.ts`).
- `tests/fixtures/golden.ts` bytes are hand-derived from upstream's minicbor layout, not captured from Rust.
- Upstream details the player follows: the cursor payload is BGRA in memory (upstream client reads it so),
  wheel signs follow upstream, the release chord is Shift+Escape. FrameAck is sent on decoder _output_
  (upstream acks on submit); revisit if the server's rate control misbehaves.
- The relay writes a Bye to gliff-server when the browser left without one; it recognises the browser's
  own Bye by comparing the frame byte-for-byte with `BYE_FRAME` (`03 00 00 00 00 00 00 00 82 0c 80`).
- Not a host protocol: `contributes.protocols` is for protocols with their own port and stored login; gliff
  rides the SSH login (ARCHITECTURE.md §8).
- Spike 1 confirmed exec streams work across the API 2 process boundary (ARCHITECTURE.md §9).
- **Contracts live in `src/shared/gliff/types.ts`**: protocol v1 types (with CBOR field numbers), the WS
  relay contract (text = JSON control, binary = one whole gliff frame per message), session options
  allow-list, error/close codes, and the function signatures the protocol modules export. Treat it as
  frozen; change it only additively and update both sides.
- Capabilities: `ui:surface`, `network:serve`, `hosts:read` (`ctx.hosts.checkAccess` needs it),
  `ssh:connect`, `credentials:use`. Never add one ahead of the code that needs it.
- `ctx.ssh.exec` errors are answered (409/502/504), never thrown: thrown errors count toward the 5-per-minute
  error budget that turns the plugin off.
- Tests replace `mock.ctx.ssh.exec` with a `vi.fn` (the mock's own exec always answers empty output).
  `createMockCtx`'s `checkAccess` says yes for any host in `hosts`, so "no access" tests use an unknown id.
- There are no tables, so `migrations/` does not exist and `migrations --check` reports nothing to do.
  Run `npm run migrations` only if a phase adds `src/backend/tables.ts`.
- `npm run validate` checks `dist/`, so run `npm run build` first or it reports missing bundles.
- Custom registry: `.github/workflows/release.yml` keeps the template's `release` job untouched (registry
  provenance is pinned to it) and adds `update-registry`, which runs `scripts/build-registry-index.mjs` and
  force-pushes `index.json` alone to the orphan `registry` branch. Only releases with a `.tmxplug.sig` are
  listed; the key's public half and id are in `scripts/registry/config.json`, the private half only in the
  `TERMIX_PLUGIN_SIGNING_KEY` secret. Changing the key breaks every install from the registry (Termix never
  follows a key change). gliff needs Termix >=26.11.2, so its versions go in the index's `gated` list, as the
  official sync does. Workflow changes must reach `main` before a release: the release job's token can't
  push `.github/workflows` changes.
- Plugin id `gliff` was checked as unused in Termix-Registry `official/index.json` and
  `community/index.json` on 2026-12-20 (see `docs/research-notes.md`). The id can never change after the
  first release.

## Project purpose

Build a community Termix plugin that lets a Termix user open a gliff remote-desktop session to one of their
Termix hosts from the browser, using Termix's own SSH pipeline (jump hosts, host keys, stored credentials).
gliff itself is MIT-licensed Rust by omacom; this plugin does not vendor or modify it, it speaks its wire
protocol.

## Read before coding

1. `node_modules/@termix-ssh/plugin-sdk/PLUGIN-GUIDE.md` (see "Read first" above).
2. [ARCHITECTURE.md](ARCHITECTURE.md): verified facts about Termix and gliff, the bridge design, security
   rules and open questions.
3. [PLAN.md](PLAN.md): pick the first unchecked task in the lowest unfinished phase, do only that, tick it.

## Verify, don't guess

Facts about the SDK, the manifest schema, the registry and the gliff protocol move. Before relying on one:

- Termix SDK: the installed `node_modules/@termix-ssh/plugin-sdk/dist/*.d.ts` and `PLUGIN-GUIDE.md`, or
  https://github.com/Termix-SSH/Termix/tree/main/packages/plugin-sdk. Types win over prose.
- gliff protocol: https://github.com/omacom/gliff `crates/gliff-proto/src/{frame.rs,msg.rs,clipboard.rs,chroma.rs}`
  and `crates/gliff-server/src/{main.rs,session.rs}`. Note the upstream commit SHA you read in
  `docs/research-notes.md` when you change protocol code.
- A working reference for a protocol plugin with WebCodecs: https://github.com/Termix-SSH/Plugin-Remote-Desktop
  (`src/frontend/rustdesk-video.ts`, `contributes.protocols`).

Clone references shallowly into a temp dir outside this repo; never commit them.

## Conventions

- TypeScript, ESM, Prettier (`npm run format`). Follow the template's layout: `src/backend/`, `src/frontend/`,
  `tests/backend/`, `tests/frontend/`.
- Pure protocol code (framing, CBOR, keycode tables) goes in modules with no Termix or DOM imports, so it can
  be unit tested and shared by backend, frontend and workers.
- Every UI string in `locales/en.json`, read with `t()`. Keep `plugin.name`/`plugin.description` equal to the
  manifest (a test enforces it).
- Every route/socket: `@openapi` block, `authz.json` entry, backend permission check
  (`ctx.rbac.require("use")` plus `ctx.hosts.checkAccess(hostId, "connect")` for host routes), and a test that
  includes a caller without the permission.
- Remote commands: build them with `shellQuote()` from the SDK, never string concatenation of user input;
  secrets never go in argv.

## Workflow

- Small branches and small PRs, one PLAN.md task each where possible.
- Conventional commits (`feat:`, `fix:`, `docs:`, `chore:`, `test:`, `refactor:`, `ci:`); commitlint runs from
  `.husky/commit-msg`.
- Termix release flow: feature work lands on a `dev-X.Y.Z` branch made from `main`, named for the version it
  ships as. `main` only changes when the Release workflow's stable run merges a dev branch. (Before the first
  release, scaffolding commits sit directly on `main`.)
- Bump `manifest.json`, `package.json` and the newest `CHANGELOG.md` section together (hard rule 16).

## Never commit secrets

Never commit `.env` files, Termix API keys (`tmx_...`), `TERMIX_PAT`, plugin signing keys
(`termix-plugin-signing.key`, `TERMIX_PLUGIN_SIGNING_KEY`), SSH private keys, host passwords, or `.tmxplug`
build output. `.gitignore` covers the common names; check `git diff --cached` before every commit.
`npx termix-plugin dev --key tmx_...` takes the key on the command line or from `TERMIX_API_KEY`: keep it in
your shell, not in a file in this repo.

## Before finishing any task

Run, in this order, and make sure each passes:

```bash
npm test
npm run typecheck
npm run build
npm run validate        # needs dist/ from build
npm run format:check
npx termix-plugin migrations --check
```

Then walk the "Done means" list above and the PLAN.md task's own acceptance notes.

## Official Termix plugin publishing rules

Sources: https://github.com/Termix-SSH/Termix-Registry/blob/main/CONTRIBUTING.md,
https://docs.termix.site/develop/community-registry, https://docs.termix.site/develop/releasing and the
"Releasing" / "Submitting to the community registry" sections of PLUGIN-GUIDE.md.

Before submitting:

- The repo is public on GitHub with an open source license (this one: Apache-2.0).
- It was made from Termix-Plugin-Template or uses the same `.github/workflows/release.yml` (keep that file
  as the template has it: the registry checks provenance from it).
- `npm test`, `npm run typecheck`, `npm run validate` and `npm run build` pass.
- The `id` is not used by an official plugin or another submission.
- `manifest.json` has a clear `name`, `description`, `author`, `repository` set to this repo, and a `docs`
  link or a README that explains use.

Releasing:

- Semver; betas are `X.Y.Z-beta.N` (N counts up on its own). Work on `dev-X.Y.Z` branches from `main`;
  `main` only changes when a stable release merges.
- Run the Release workflow by hand from the dev branch: `stable` (tests, builds, publishes `X.Y.Z`, merges
  into `main`, deletes the branch), `beta`, or mode `dry-run` (builds and packs, publishes nothing).
- Releases are immutable (turn on immutable releases in repo settings); a fix is always a new version.
- No secrets needed. The workflow records GitHub build provenance (`.tmxplug.sigstore.json`) and the run
  summary shows the `sha256`. `TERMIX_PAT` is only needed when a dev branch changes `.github/workflows`.
- CHANGELOG: newest first, no `## Unreleased`, no dates; sections Added/Changed/Fixed/Removed/Deprecated/Security.

CI (shared `plugin-ci.yml`): zizmor lints workflows (actions pinned to full SHAs, no `${{ }}` inside `run:`);
every lockfile entry must come from `registry.npmjs.org` over https with a sha512 integrity; osv-scanner
fails on known vulnerabilities with a fix; installs use `npm ci --ignore-scripts`; the authz table is run
against a real core.

Submitting:

1. Release a stable or beta version.
2. Fork https://github.com/Termix-SSH/Termix-Registry and add `community/plugins/gliff.json`:

   ```json
   {
     "$schema": "../../community-submission-schema.json",
     "id": "gliff",
     "repository": "https://github.com/<owner>/termix-gliff-plugin",
     "maintainers": ["<your-github-username>"],
     "versions": [
       { "version": "X.Y.Z", "sha256": "<from the release run summary>" }
     ]
   }
   ```

   Newest version first; every new version is its own PR added to the top of `versions`.

3. Open the PR. The Check submission job verifies the sha256, the manifest (id, version, repo), the build
   provenance and that the author is a maintainer. The Termix bot posts an AI security review; then a person
   reviews the source at the release tag and merges. It is listed in `community/index.json` a few minutes later.

Reviewers check that: the source does what the name and description say and nothing else; nothing is
obfuscated or minified and no code is downloaded and run at runtime; there are no network calls, tracking or
telemetry the user didn't ask for; capabilities and permissions are the fewest needed; `package.json`
scripts and dependencies fetch or run nothing unexpected at install/build; secrets are used only for their
purpose; the name and icon don't pretend to be official.

For this repo: do not make it public, run a real release, or open a registry PR without Matthew's explicit
approval.
