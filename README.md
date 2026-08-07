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

- [Connectors](docs/connectors.md) — the venue index: where connector code and
  docs live, the four documentation layers, how to add a new venue, and the
  full table of all 92 venues with their doc status.
- [Browser-direct connectors ("local mode")](docs/browser-direct-connectors.md) —
  how authenticated venue calls can bypass the Nitro proxy and run straight from
  the browser where CORS allows, the per-venue CORS matrix, the security model,
  and how to add a new direct-capable venue.
- [Devices](docs/devices.md) — the account's session ledger (Settings → Devices):
  why revocation is modelled in the app at all, what is server-derived vs
  self-reported, how IP geolocation is resolved at the edge, the per-account IP
  deny list, and what privacy mode does and doesn't record.
- [Deep links](docs/deep-links.md) — the URL contract. Every panel, dock popup,
  workspace, screen and marketplace listing is addressable (`/?connectors=binance`,
  `/?w=Forex&screen=Oanda`, `/?market=<id>`) and round-trips: what you see is what a
  shared link reopens.
- [Sharing and selling](docs/marketplace-payments.md) — the one share dialog, what
  travels per kind, listing pages, and the USDC-on-Solana payment rail (wallet to
  wallet, no escrow, no cut).

## Branch promotion

Promote only along `dev` → `stg` → `main`. The **Branch promotion** workflow
rejects PRs into `stg` that are not from `dev`, and PRs into `main` that are not
from `stg`.

Native GitHub branch protection / rulesets need Pro/Team on a private repo; until
then this workflow is the enforce path. After upgrading, add matching rulesets
(block direct pushes / force-pushes on `main` and `stg`, require the promotion
check) so admins cannot bypass it either.

## Releasing

Releases are **commit-driven** via
[semantic-release](https://semantic-release.gitbook.io/) — there is no manual
changelog or version bump. Commit messages follow
[Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`,
`chore:`, …).

Branch roles (see `.releaserc.json`):

- **`dev`** is a **prerelease** line. Every releasable push cuts
  `0.8.5-dev.1`, `0.8.5-dev.2`, … and a GitHub **Pre-release**.
- **`main`** is the **stable** line. A `stg` → `main` promote publishes the
  matching stable version (`0.8.5`) as a full GitHub Release on the default
  channel, then back-merges `main` into `dev` so both branches share the same
  baseline. `package.json` / `CHANGELOG.md` conflicts during that back-merge
  are resolved in CI by keeping `dev`'s package contents while adopting
  `main`'s released version.

While the product is pre-1.0, `BREAKING CHANGE:` / `feat!:` still bump the
**minor** base; everything else bumps **patch**. Reserve `1.0.0` for the
deliberate stable launch — remove the `breaking → minor` rule in
`.releaserc.json` when you are ready to promote majors again.

Never edit `CHANGELOG.md` by hand.
