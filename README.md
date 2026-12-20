# termix-plugin-gliff

A [Termix](https://github.com/Termix-SSH/Termix) plugin for opening
[gliff](https://github.com/omacom/gliff) sessions (Hyprland remote desktop over SSH) in the Termix browser UI.

It is not affiliated with the Termix team or with the gliff authors.

## Status

**1.0.0: stable.** Tested end to end on a Termix server against a live Omarchy Hyprland desktop: Check host,
Connect, live H.264 video decoded with WebCodecs, and keyboard and mouse input. It includes Check host, the
SSH-to-WebSocket relay (`/plugin-ws/gliff/session`) and the in-browser player (keyboard, mouse, cursor,
reconnect, stats, opt-in text clipboard). Capabilities: `ui:surface`, `network:serve`, `hosts:read`,
`ssh:connect`, `credentials:use`. User docs: [docs/index.md](docs/index.md).

Planned after 1.0 (see [PLAN.md](PLAN.md) Phase 4 and 5): testing the CPU encoder, jump hosts and the
untrusted-host-key path; better non-US keyboard layouts; gliff's 4:4:4 colour (Dual420); and golden protocol
fixtures captured from the real Rust encoder (today's are derived by hand from upstream's layout).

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
- The Release workflow (`.github/workflows/release.yml`, kept as the template ships it) is run by hand:
  stable, beta or dry-run. Releases are immutable; no secrets needed; it records build provenance and prints
  the `sha256`.
- A community listing needs a public repo with an open source license, passing test/typecheck/validate/build,
  an unused id, and a PR to Termix-Registry adding `community/plugins/gliff.json`, followed by an automated
  check, an AI security review and a human review.

Releases are published on GitHub by the Release workflow, with build provenance. The plugin is not
submitted to the Termix community registry; that happens only when the maintainer decides.

## License

Apache License 2.0, see [LICENSE](LICENSE). gliff is MIT-licensed by its authors; this plugin does not
include gliff code.
