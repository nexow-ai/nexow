# Built-in starter widgets

A pack of finished widgets ships with the app. A new account is given them as an
**Examples** workspace on first boot, and they are published to the marketplace under the
official account so anyone can browse, install and fork them.

Each one carries the **real conversation that built it** and its **real version
history** — which is the point. A new user's first widget is not a blank box; it is a
working thing they can open, read the argument behind, edit and take apart.

## What the pack has to cover

**One example per keyless venue.** Every venue a brand-new account can already read with
nothing connected — the open-data ones (Open-Meteo, USGS, Frankfurter, World Bank,
Wikipedia, Wikidata, Overpass, Nominatim, OpenSky, Nager.Date, GDELT, the public-APIs
directory), the keyless market ones (Binance, Kraken, KuCoin, OKX, Bybit, BitMEX,
Deribit, Hyperliquid, CCXT, LMAX, Jupiter, Curve, PancakeSwap), the prediction markets
(Polymarket, Kalshi, PredictIt) and the keyless social ones (Hacker News, Bluesky,
Mastodon, Lemmy, DEV) — gets a widget that shows what that venue is *for*.

A venue with no example may as well not be in the catalogue: nothing else on a first boot
tells a user that this app reads flight positions, SPARQL, an options chain and a
fediverse timeline. The list of keyless venues is `PROVIDERS[id].requiresKey === false`,
which is the same rule `isVenueConnected()` uses to let a widget read one with no
connection at all.

## Where everything lives

| | |
|---|---|
| `starter/` | the pack itself + its automation (see `starter/README.md`) |
| `starter/briefs.ts` | what each example is asked for — the prompts that get sent |
| `app/onboarding/starterPack.ts` | the on-disk format, parsing, and folder → `WidgetArtifact` |
| `app/onboarding/starterPackFiles.ts` | the eager `?raw` glob — one lazily-imported chunk |
| `app/composables/account/useStarterPack.ts` | seeding the Examples workspace |
| `supabase/migrations/0136_widget_templates.sql` | the curation registry |

## Not a second catalogue

Every template is an ordinary `marketplace_assets` row published by the official account
through `publish_marketplace_asset` — the same RPC, sanitizers, lineage DAG, install path
and royalty chain as anyone else's work. Nothing about a starter widget is special-cased
server-side, deliberately: a user who forks one continues a real lineage instead of
discovering that the app's own examples live in a private dialect.

`widget_templates` adds only the curation on top — which published assets make up the
pack, in what order, on which screen, and whether they are still in it. One row per
`slug`, where the slug is owned by the repo folder. Writes are **service-role only**
(there is no write policy at all); reads are public, because a signed-out visitor may be
looking at a listing page for one.

## The template library

`starter/templates/` is a second folder in the same format: official templates that are
published and registered exactly like the pack but with `widget_templates.starter =
false`. They show in the Templates menu (which lists every `enabled` row) and are never
seeded — first-run seeding reads `starter = true` rows and the manifest only. Every
template, pack or library, carries a `cover.jpg` that becomes its listing's `media[0]`
(see `starter/README.md` → Covers).

## The loop

```
   briefs.ts  ──▶  starter:build  ──▶  starter:smoke  ──▶  starter:seed  ──▶  commit
   (the asks)      (real codegen)      (run them all)      (publish + stamp)
                          │                                       │
                          └──────────▶   starter/    ◀────────────┘
                                             │
                          new account  ◀─────┘  (bundled, seeded at first boot)
```

`starter:build` runs each brief through **`runWidgetToolLoop`** — the same module the
Nitro codegen route and the browser's BYOK path both drive, with the same contract, tools
and in-turn verifier. Only the shell differs: no HTTP stream, no credit ledger, no
browser. So the widgets are genuinely model-built and the transcripts are genuine.
Crucially it runs with **no providers**, exactly what a new account has, so what comes
out works on day one.

The folder is the source of truth; the database is derived. `starter:seed` applies it to
a project idempotently — a slug whose registered `code_hash` matches is skipped, one
whose code changed is published as the **next version of its existing lineage** — and
stamps the resulting asset back into `template.json` so the committed pack carries the
provenance every seeded copy inherits. `starter:pull` is the reverse, for a widget built
or edited in the app rather than by the script.

The scripts refuse to write to a remote project without `--yes`. Marketplace history is
append-only: a mistaken publish can be unlisted, never removed.

## Seeding, and what gates it

`useStarterPack().seedStarterPack()` runs from `OnboardingTour.vue` on the same signal
that opens the tour — boot `ready` + a genuinely new account. Three gates:

1. **`nexow-starter-seeded`** — a replicated settings key (`SETTINGS_DOC_KEYS`), so the
   pack arrives once per **account**, not once per device. Also re-read on account
   switch (`rehydrateWorkspace.ts`), or the outgoing account's flag would skip the
   incoming one.
2. **`isDefaultLayout(workspaces)`** — never seed a canvas somebody has already used.
3. **`force`** — Settings → General → *Add examples* overrides both, for accounts that
   predate the pack and for anyone who deleted the workspace and wants it back.

The active workspace is **not** changed: the examples land beside the user's own empty
Workspace 1, so the onboarding send-off still puts its prefilled composer box on an empty
screen. The whole pack is one undo step.

Every seeded widget is stamped as the marketplace install it actually is —
`copiedLineage(lineage, starterInstall(...))` plus an `AssetOrigin` — so improving one
and publishing it continues the official lineage instead of starting a rival copy.

### Bundled ids vs. this database

The asset ids in the folder belong to the project the pack was published from. A dev or
staging project that ran `starter:seed` published its own copies under different ids. So
seeding resolves `slug → asset_id` from `widget_templates` first and only falls back to
the bundled ids when that read fails (offline, privacy mode, a project with no registry).
Seeding the examples matters more than the precision of their stamp — it never blocks on
the lookup.

An example that has been **built but never published** carries no asset stamp at all. It
still seeds; it simply arrives as ordinary local work, which is the truth about it. The
`lineage` minted at build time is committed either way, so every copy of an example
shares the widget's identity even before it reaches a marketplace.

## Updating a template later

Publish a new version, `starter:pull`, commit. New accounts get the new version;
**already-seeded users keep their copy**, which is correct — it is theirs now, possibly
edited. There is no push-update path and there should not be one.

## Verification

| | |
|---|---|
| `bun run starter:smoke` | runs the whole pack in real Chrome and reports `smokeVerdict()` per widget — boot errors, runaway `requestAnimationFrame`, slow frames, blank renders — plus a screenshot each. Needs a dev server and `puppeteer-core`. |
| `NEXOW_LIVE=1 bunx vitest run test/live/live-starterPack.test.ts` | every public endpoint the committed code names still answers. Derived from the code, so it never goes stale. |
| `test/onboarding/starterPack.test.ts` | the format, and the integrity of the committed pack (placements don't overlap, every version has a body, every widget ships its conversation). |
| `test/account/useStarterPack.test.ts` | where the pack lands, what it stamps, and the gates. |

## Adding another

See `starter/README.md` — build, verify, publish, `starter:pull --slug <slug>`, place it
in `starter/manifest.json`, and add EN/ES copy if it needs a new screen name.

Rules an example has to meet:

- **Zero connections.** Keyless public data only. An example that opens on
  "Connect OANDA" is worse than an empty canvas.
- **It earns its venue.** Not a fetch-and-list demo: the thing that makes that source
  worth reading (a curve, a divergence, a map, a comparison) plus a way to touch it —
  selections that persist, brushing, pinning, an event on the widget bus.
- **A clean smoke verdict.**
- **It survives its data source having a bad day** — an empty or failing response renders
  a real message, never a blank tile.
- **Nothing personal in the conversation.** The publish sanitizer drops attachments,
  spend and reasoning; the words travel verbatim. Read the thread before publishing.
