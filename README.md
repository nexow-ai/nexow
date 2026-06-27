# Nexow

An AI-native dashboard builder. Describe a widget in natural language and Nexow
generates its source, runs it in a sandboxed iframe, and lays it out on a
free-form canvas — with live data routed through pluggable market-data
connectors (OANDA, …).

Built with [Nuxt 4](https://nuxt.com), Vue 3, [@nuxt/ui](https://ui.nuxt.com),
Tailwind CSS, and the Anthropic SDK. State is held in Nuxt `useState`;
per-widget code, versions, logs, and the widget library are persisted in
IndexedDB.

## Requirements

- Node.js ≥ 22
- [bun](https://bun.sh) (the package manager for this project)

## Setup

```bash
bun install
```

Provide an Anthropic API key for widget codegen (server-only):

```bash
# .env
NUXT_ANTHROPIC_API_KEY=sk-ant-...
```

## Development

```bash
bun run dev        # start the dev server on http://localhost:3000
bun run build      # production build
bun run preview    # preview the production build
```

## Testing

```bash
bun run test            # watch mode
bun run test:ci         # single run (CI)
bun run test:coverage   # with coverage
bun run typecheck       # nuxt typecheck
```

## Docs

Deeper architecture notes live in [`docs/`](docs/):

- [Browser-direct connectors ("local mode")](docs/browser-direct-connectors.md) —
  how authenticated venue calls can bypass the Nitro proxy and run straight from
  the browser where CORS allows, the per-venue CORS matrix, the security model,
  and how to add a new direct-capable venue.

## Releasing

Releases are **commit-driven** via
[semantic-release](https://semantic-release.gitbook.io/) — there is no manual
changelog or version bump. Commit messages follow
[Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`,
`refactor:`, …); on every push to `main`, the **Release** GitHub Action:

1. determines the next version from the commits since the last release,
2. regenerates `CHANGELOG.md`,
3. updates `package.json`, tags, and creates a GitHub Release.

So the changelog always reflects the commit history — never edit `CHANGELOG.md`
by hand. `feat:` → minor, `fix:` → patch, `feat!:` / `BREAKING CHANGE:` → major.
