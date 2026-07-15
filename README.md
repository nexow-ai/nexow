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

No keys are needed to run the app. By default it runs **fully local**: the user
adds their own Anthropic key in Settings → General ("private" mode) and widget
codegen runs in their browser — nothing is sent to the server, so an
unauthenticated user costs the operator nothing.

The server-side (platform) codegen path is **on by default**: signed-in users can
spend credits instead of bringing a key. It's safe because those routes are
credit-gated — they authenticate the user and reserve credits before any spend, so
an anonymous caller gets `401` and a user with no credits `402`, never an un-metered
drain. Provide a server key so platform mode has something to spend:

```bash
# .env
NUXT_ANTHROPIC_API_KEY=sk-ant-...   # operator key, only spent in platform mode
# NEXOW_PLATFORM_CODEGEN=0          # opt OUT: BYOK-only deployment (routes return 503)
# NUXT_CODEGEN_SECRET=…             # optional: also require this header on those routes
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
3. updates `package.json`, tags, and creates a GitHub Release,
4. back-merges `main` into `dev` and cuts the next `dev` prerelease so both
   branches stay on the same version baseline (e.g. `0.6.0` on `main` →
   `0.6.0-dev.1` on `dev`).

Pushes to `dev` continue to cut integration prereleases (`0.6.0-dev.2`, …)
between main promotions. `package.json` / `CHANGELOG.md` conflicts during the
automatic back-merge are resolved in CI by keeping dev's package contents while
adopting main's released version.

So the changelog always reflects the commit history — never edit `CHANGELOG.md`
by hand. While the product is pre-1.0, `feat:` and `feat!:` / `BREAKING CHANGE:`
both cut a **minor** (`0.5.0` → `0.6.0`); `fix:` cuts a **patch**. Reserve
`1.0.0` for the deliberate stable launch — remove the `breaking → minor` rule in
`.releaserc.json` when you are ready to promote majors again.
