# `starter/` — the built-in example widgets

Ten finished widgets that ship **with** the app: seeded onto an "Examples" workspace the
first time an account boots, and published to the marketplace under the official account
so anyone can browse, install and fork them.

Each one carries the **real conversation that built it** and its **real version history**.
That is the whole point — a new user's first widget is not a blank box, it is a working
thing they can open, read the build chat of, and take apart.

This folder is the **source of truth**. The database is derived from it.

---

## The loop

```
   build in the app  ──▶  publish (public)  ──▶  starter:pull  ──▶  commit
        (real AI)          (marketplace)         (DB → folder)      (this folder)
                                                                        │
   new account  ◀──  first-run seeding  ◀──  bundled at build time  ◀────┤
                                                                        │
   dev / staging DB  ◀──────────────  starter:seed  ◀────────────────────┘
                                      (folder → DB)
```

1. **Build.** Sign in to the app as the official account and build the widget through the
   normal composer — real prompts, real codegen, real repair rounds. Every accepted
   iteration is a real version; the thread is the real conversation.
2. **Verify.** `bun run starter:smoke` mounts each widget in headless Chrome and fails on
   a boot error, a runaway `requestAnimationFrame`, slow frames or a blank render.
   `bun run test:live` checks that every public endpoint it calls still answers.
3. **Publish.** Share → visibility **public** (every version's code *and* the
   conversation), listed in the marketplace.
4. **Pull.** `bun run starter:pull` writes `widgets/<slug>/` from the published asset —
   i.e. the exact sanitized bytes every installer receives — and upserts the
   `widget_templates` row. Commit the result.
5. **Seed elsewhere.** `bun run starter:seed` applies this folder to another environment
   (dev, staging, a fresh local project): it publishes anything missing or changed as the
   official account and upserts the registry. Idempotent — an unchanged run publishes
   nothing and mints no new version.

## Layout

```
manifest.json           the pack: which slug sits on which screen, in what order, where
widgets/<slug>/
  template.json         metadata, asset stamps, version index, lineage + commit history
  chat.json             the build conversation (PublishedChatMessage[])
  v1.js … vN.js         every published version's code, oldest first
scripts/
  lib/                  shared: folder I/O, artifact assembly, Supabase clients
  pull.ts               DB → folder
  seed.ts               folder → DB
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
- **Clean smoke verdict.** No boot errors, no runaway animation loop, no blank render.
- **It must survive its data source having a bad day** — an empty or failing response
  renders a real message, never a blank tile.
- **Nothing personal in the conversation.** The publish sanitizer drops attachments,
  spend and reasoning, but the *words* travel verbatim. Read the thread before publishing.

## Adding an eleventh

1. Build, verify and publish it as above.
2. Add its slug to `manifest.json` with the screen and geometry it should occupy.
3. `bun run starter:pull --slug <slug>`.
4. Add EN/ES copy if it needs a new screen name (`i18n/locales/*/account.json`).

Existing accounts are never re-seeded: they can add the pack from
**Settings → General → Add example widgets**.

See `docs/starter-widgets.md` for how seeding is gated and what happens when a template
is updated later.
