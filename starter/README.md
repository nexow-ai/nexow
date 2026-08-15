# `starter/` — the built-in example widgets

Finished widgets that ship **with** the app: seeded onto an "Examples" workspace the
first time an account boots, and published to the marketplace under the official account
so anyone can browse, install and fork them.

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
                          new account  ◀─────┘  (bundled, seeded at first boot)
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

The app reads this folder through a compile-time `import.meta.glob`
(`app/onboarding/starterPackFiles.ts`), so a dev server that was already running when
you added a folder will not see it until that file is re-transformed — `touch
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
2. Place it in `manifest.json` with the screen and geometry it should occupy.
3. `bun run starter:build --slug <slug>`, then smoke it, then
   `bun run starter:seed --slug <slug> --yes`.
4. Add EN/ES copy if it needs a new screen name (`i18n/locales/*/account.json`).

(Built it in the app instead? Publish it there and `bun run starter:pull --slug <slug>`.)

Existing accounts are never re-seeded: they can add the pack from
**Settings → General → Add example widgets**.

See `docs/starter-widgets.md` for how seeding is gated and what happens when a template
is updated later.
