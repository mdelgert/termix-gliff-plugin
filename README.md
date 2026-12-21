# termix-plugin-gliff

A [Termix](https://github.com/Termix-SSH/Termix) plugin for opening
[gliff](https://github.com/omacom/gliff) sessions (Hyprland remote desktop over SSH) in the Termix browser UI.

It is not affiliated with the Termix team or with the gliff authors.

## Status

**1.2.5: stable.** 1.2.5 adds double-click to lock the toolbar **Super** button on. 1.2.4 removed the Fullscreen button (Termix's plugin frame may not go fullscreen). 1.2.3
made the toolbar **Super** button one-shot (click, then press a key) and removed the Super remap. 1.2.1
added a toolbar **Super** button (for desktops, like
Hyprland, that keep the real Super key), and lets you change screen and keyboard while connected (the tab
reconnects on its own). 1.2.0 added screen modes (a private headless screen or a chosen monitor, per host or per
session), 4:4:4 colour (Dual420) where the browser can show it, pictures on the clipboard, non-US keyboard
layouts and a tidier, HiDPI-exact player. 1.1.0 added the per-host gliff section in Edit Host and the gliff
connect button on host rows (see below). Tested end to end on a Termix server against a live Omarchy Hyprland desktop: Check host,
Connect, live H.264 video decoded with WebCodecs, and keyboard and mouse input. It includes Check host, the
SSH-to-WebSocket relay (`/plugin-ws/gliff/session`) and the in-browser player (keyboard, mouse, cursor,
reconnect, stats, opt-in clipboard). Capabilities: `ui:surface`, `network:serve`, `hosts:read`,
`ssh:connect`, `credentials:use`. User docs: [docs/index.md](docs/index.md).

Not live-tested yet (see [PLAN.md](PLAN.md) Phase 5): the CPU encoder, jump hosts, the untrusted-host-key
path, the 1.2.0 headless screen, Dual420 and keymaps against a real gliff-server; and golden protocol fixtures
captured from the real Rust encoder (today's are derived by hand from upstream's layout). Clipboard files are
not supported.

## Per-host gliff (Edit Host) and the host's gliff button

Open a host in **Edit Host** (advanced view, with the SSH settings) and turn on **Enable gliff**. Optional
settings sit under it: **Video encoder** (Auto, GPU or CPU, which becomes `gliff-server --video`), **Low
bandwidth** (`--low-bandwidth`), **Screen** (focused monitor, a private headless screen with `--headless`, or a
specific monitor with `--output <name>` and **Monitor name**) and **Keyboard layout** (an XKB layout such as
`de`, sent as a keymap). The tab's **Options** panel overrides screen and keyboard for one session. Save, and the host's row in the host list gets a gliff button: one click opens
that host's gliff tab and connects. The button has a low priority, so it never becomes the host's default
connection. The host context menu (**Open in gliff**) and the sidebar tab keep working for every SSH host; the
sidebar picker lists gliff-enabled hosts first, marked "(gliff on)". Details: [docs/index.md](docs/index.md).

## Install from Custom Registry

This repo publishes its own signed Termix plugin registry. Add it once and Termix lists gliff under
**Plugins → Browse** and offers updates when a new version is released.

- Registry URL: `https://raw.githubusercontent.com/mdelgert/termix-gliff-plugin/registry/index.json`
- Signing key fingerprint (key id): `656af649afc42603`
- Public key: `KbGkvjgZs/LM2EjnEEdtZRMv3Xm8O1dg8cR74KYGpUA=`

As a Termix admin (Termix 26.11.2 or newer):

1. Open **Plugins → Registries → Add registry**.
2. Paste the registry URL and click **Check**.
3. Confirm Termix shows the key fingerprint `656af649afc42603`. If it shows anything else, stop: the index
   was not signed by this repo's key.
4. Click **Trust and add**.
5. Install **gliff** from **Plugins → Browse**.

A plugin only updates from the registry it was installed from. If you installed gliff from a file, or later
from the Termix community registry, it does not pick up updates from this one (and the reverse); uninstall
it and install it again from the registry you want to follow.

The index lives on the orphan `registry` branch. The Release workflow rebuilds it after every release
(`scripts/build-registry-index.mjs`): it lists each release that has a `.tmxplug` and a `.tmxplug.sig`
signed with this key, so v1.0.0, which has no `.sig`, is not listed. Termix caches the index for 15 minutes.

## How it works

gliff's native client is a GTK app that runs `ssh host gliff-server --stdio` and speaks a small framed CBOR
protocol carrying H.264 video. This plugin instead:

1. opens an SSH exec channel to `gliff-server --stdio` through Termix's own SSH pipeline (`ctx.ssh`), so jump
   hosts, host-key checks and stored credentials work as configured in Termix;
2. relays the gliff byte stream over a plugin WebSocket to the browser;
3. parses the protocol in the sandboxed plugin frame, decodes H.264 with WebCodecs, draws to a canvas and
   sends keyboard, pointer and frame acks back.

Requirements on the remote host are gliff's: Hyprland running, `gliff-server` installed. Full design,
trade-offs, security notes and open questions: [ARCHITECTURE.md](ARCHITECTURE.md).

## Setup

You need Node 24 (`.nvmrc`; the package allows `>=22.12.0`) and, for live testing, a Termix server
(26.11.2+) you administer with Plugin developer mode on.

```bash
npm install
npm test
npm run typecheck
npm run build
npm run validate        # run after build: it checks dist/
npm run format:check
npx termix-plugin migrations --check
npm run pack            # writes gliff-<version>.tmxplug
```

Install on a dev server (rebuilds on save). Keep the API key in your shell, never in a file here:

```bash
npx termix-plugin dev --server http://localhost:30001 --key "$TERMIX_API_KEY"
```

## Docs

- [AGENTS.md](AGENTS.md): conventions, workflow and checks for people and AI tools working on this repo
  ([CLAUDE.md](CLAUDE.md) points to it)
- [ARCHITECTURE.md](ARCHITECTURE.md): verified Termix and gliff facts and the bridge design
- [PLAN.md](PLAN.md): phased task list
- [docs/index.md](docs/index.md): user docs page (linked from `manifest.json`)
- [docs/research-notes.md](docs/research-notes.md): upstream commits the docs were checked against

## Releasing and publishing (summary)

Follows the Termix plugin rules ([releasing](https://docs.termix.site/develop/releasing),
[community registry](https://docs.termix.site/develop/community-registry),
[Termix-Registry CONTRIBUTING](https://github.com/Termix-SSH/Termix-Registry/blob/main/CONTRIBUTING.md)):

- Semver, betas `X.Y.Z-beta.N`. Work on `dev-X.Y.Z` branches from `main`; `main` changes only when a stable
  release merges.
- The Release workflow (`.github/workflows/release.yml`) is run by hand: stable, beta or dry-run. Its
  `release` job is the template's, unchanged: it records build provenance, prints the `sha256` and signs
  the file with the `TERMIX_PLUGIN_SIGNING_KEY` secret (the `.sig` asset). An added `update-registry` job
  then rebuilds the custom registry index on the `registry` branch. Releases are immutable.
- A community listing needs a public repo with an open source license, passing test/typecheck/validate/build,
  an unused id, and a PR to Termix-Registry adding `community/plugins/gliff.json`, followed by an automated
  check, an AI security review and a human review.

Releases are published on GitHub by the Release workflow, with build provenance. 1.0.0 was submitted to
the Termix community registry in
[Termix-SSH/Termix-Registry#66](https://github.com/Termix-SSH/Termix-Registry/pull/66) (in review).

## License

Apache License 2.0, see [LICENSE](LICENSE). gliff is MIT-licensed by its authors; this plugin does not
include gliff code.
