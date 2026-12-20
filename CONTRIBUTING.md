# Contributing to gliff for Termix

Read [AGENTS.md](AGENTS.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [PLAN.md](PLAN.md) first.

## Development

```bash
npm run build      # build into dist/
npm run test       # run this plugin's tests
npm run typecheck  # type-check this plugin
npm run validate   # check manifest.json (after build)
npm run migrations # write migrations after adding/changing src/backend/tables.ts
npm run pack       # pack dist/ into a .tmxplug
npm run format     # format the code with Prettier
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (checked by commitlint).

## Docs

The docs for this plugin are in [docs/](docs/), and `docs` in `manifest.json` links to them. Settings, permissions, services, environment variables and the API reference are made from `manifest.json` and the `@openapi` comments in the code, so keep those up to date instead of writing them by hand. See [writing docs](https://docs.termix.site/develop/docs).
