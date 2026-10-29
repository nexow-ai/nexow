# `starter/` — the built-in example widgets

Finished widgets that ship **with** the app: filed into categories
(`app/onboarding/templateCategories.ts`) that a new account picks from during onboarding —
each pick becomes a screen of its "Examples" workspace — and published to the marketplace
under the official account so anyone can browse, install and fork them.

**One per keyless venue.** Everything a brand-new account can already read with nothing
connected — every open-data venue, every keyless market venue, the prediction markets and
the keyless social venues — has an example here that shows what that source is *for*. A
venue nobody has an example for may as well not be in the catalogue.

Each one carries the **real conversation that built it** and its **real version history**.
That is the whole point — a new user's first widget is not a blank box, it is a working
thing they can open, read the build chat of, and take apart.

This folder is the **source of truth**. The database is derived from it.

---

## The loop

```
   briefs.ts  ──▶  starter:build  ──▶  starter:smoke  ──▶  starter:seed  ──▶  commit
   (the asks)      (real codegen)      (run them all)      (publish + stamp)
                          │                                       │
                          └──────────▶  this folder  ◀────────────┘
                                             │
                          new account  ◀─────┘  (bundled, seeded by the categories it picks)
```

1. **Build.** `bun run starter:build` runs each brief in `briefs.ts` through the app's
   real codegen loop — `runWidgetToolLoop` with the same contract, the same tools and the
   same in-turn verifier the composer uses. Every turn that writes code becomes a
   version; the transcript is the real conversation. Built with **no connections
   attached**, which is what a new account has, so whatever comes out runs on day one.
2. **Verify.** `bun run starter:smoke` mounts each widget in headless Chrome and fails on
   a boot error, a runaway `requestAnimationFrame`, slow frames or a blank render.
   `NEXOW_LIVE=1 bunx vitest run test/live/live-starterPack.test.ts` checks that every
   public endpoint the code names still answers.
3. **Publish.** `bun run starter:seed --yes` publishes each widget as the official
   account through the ordinary `publish_marketplace_asset` RPC (all versions + the
   conversation), upserts the `widget_templates` row, and **stamps the asset back into
   `template.json`** so the committed pack carries the provenance every seeded copy
   inherits. Idempotent: a slug whose `code_hash` already matches is skipped, and one
   whose code changed publishes as the next version of its existing lineage.
4. **Commit** the folder.

`bun run starter:pull` is the other direction — re-reading a published asset back into
the folder. Use it when a widget was built or edited in the app rather than by the
script, or to catch a slug up with a version published elsewhere.

## Layout

```
manifest.json           the pack: which slug sits on which screen, in what order, where
briefs.ts               what each example is asked for — the prompts that get sent
widgets/<slug>/
  template.json         metadata, asset stamp, version index, lineage + commit history
  chat.json             the build conversation (PublishedChatMessage[])
  v1.js … vN.js         every version's code, oldest first
  cover.jpg             the marketplace cover (media[0]) — `starter:smoke --covers`
templates/<slug>/       the template LIBRARY: same format, published and registered
                        with `starter = false` — in the Templates menu, never seeded
scripts/
  lib/                  shared: folder I/O and Supabase clients
  build.ts              briefs → folder (the real codegen loop)
  seed.ts               folder → DB (publish as the official account, stamp back)
  pull.ts               DB → folder
  smoke.ts              headless Chrome run of the whole pack
```

Widget code lives here rather than under `app/` on purpose: `nuxt typecheck` includes
`app/**/*` with `allowJs`, and model-authored widget code is not written against this
repo's tsconfig.

The app reads `widgets/` AND `templates/` through compile-time `import.meta.glob`s
(`app/onboarding/starterPackFiles.ts`): titles and cover URLs eagerly, for the category
picker, and each example's content lazily, as one chunk per slug that only a user who
picks its category downloads. A dev server that was already running when you added a
folder will not see it until that file is re-transformed — `touch
app/onboarding/starterPackFiles.ts`, or restart.

## Rules for an example

- **Zero connections.** Keyless public data only (`ctx.data.http`, keyless venues,
  `ctx.map`, `ctx.store`). An example that opens on "Connect OANDA" is worse than an
  empty canvas.
- **It earns its venue.** Not fetch-and-list: the cross-section, curve, map or comparison
  that makes that source worth opening, plus a way to touch it — a selection that
  persists, a brush, a pin, an event emitted for a wired neighbour.
- **Clean smoke verdict.** No boot errors, no runaway animation loop, no blank render.
- **It must survive its data source having a bad day** — an empty or failing response
  renders a real message, never a blank tile.
- **Nothing personal in the conversation.** The publish sanitizer drops attachments,
  spend and reasoning, but the *words* travel verbatim. Read the thread before publishing.

## Adding another

1. Add a brief to `briefs.ts` — the ask, plus the follow-up turns that make it better.
2. Place it in `manifest.json` with the screen and geometry it should occupy (the
   scripts' `screen`/`sort` and the `starter` flag come from there).
3. `bun run starter:build --slug <slug>`, then smoke it, then
   `bun run starter:seed --slug <slug> --yes`.
4. File it under a category in `app/onboarding/templateCategories.ts` —
   `test/onboarding/templateCategories.test.ts` fails until every folder is filed. A new
   category needs EN/ES `name`, `blurb` and `idea` under `account.templateCategories`.

(Built it in the app instead? Publish it there and `bun run starter:pull --slug <slug>`.)

## The template library

`templates/<slug>/` holds official templates that are **not** part of the manifest
pack: published by the official account and registered in `widget_templates` with
`starter = false`, so the apps list them in the Templates menu. Same folder format; no
manifest placement. In this app they are filed into the categories like any example,
so a user who picks "Games" gets them on their Examples workspace. `starter:seed`
applies both folders, and `starter:smoke --library` runs both.

A library template written by hand says so: its versions carry `origin: "manual"` and
its conversation is the brief it was written from plus a plain note that no model
generated the code.

## Covers

Every folder ships a `cover.jpg`, which `starter:seed` uploads to the official
account's folder of the public `profile-posts` bucket (content-addressed:
`<uid>/marketplace-media/<slug>-<sha256>.jpg`) and publishes as the listing's
`media[0]` — the cover the marketplace cards and the mobile Templates menu show. A cover
added or changed on an already published template is set on that listing as an author
`media` edit (what the app's listing editor does), not as a new version.
`bun run starter:smoke --covers` captures them: each widget in the light theme at
390×390, screenshotted once it has settled.

Existing accounts are never re-seeded: they can pick categories from
**Settings → General → Browse examples**.

See `docs/starter-widgets.md` for how seeding is gated and what happens when a template
is updated later.
