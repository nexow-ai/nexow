# Supabase setup (accounts, auth, profiles, cloud storage)

These migrations back auth, profiles, community, bots, billing and — since the
cloud-default rewrite — the per-entity workspace storage. Apply them to your Supabase
project, then configure auth providers and environment keys.

## 1. Apply the schema

Either paste each file in the Supabase **SQL editor** (in order), or use the CLI:

```bash
supabase db push        # applies supabase/migrations/*.sql in order
```

Highlights (the files are self-documenting; numbering is strictly ordered, `0031` is a
deliberate gap — never reuse a version key):

| File | Creates |
| --- | --- |
| `0001_profiles.sql` | `profiles` table + RLS + `handle_new_user` trigger |
| `0002_storage.sql`  | `avatars`, `banners` (public) and `sync` (private, legacy) buckets + policies |
| `0003_email_lookup.sql` | `email_lookup()` — service-role-only email existence check |
| `0004`–`0005`, `0011`, `0032`, `0035` | LEGACY snapshot sync (`user_sync`, `sync_push()` CAS, `sync_credentials` vault, realtime nudge). Retired from the app 2026-07 but KEPT read-only: first cloud-mode login migrates the old snapshot into `user_docs` (`app/sync/migrateLegacy.ts`). Drop only after all users have migrated. |
| `0007_username_claim.sql` | `username` format + uniqueness, `handle_new_user` seeds the handle, `username_available()` |
| `0008`–`0010`, `0016`, `0019` | Bots: specs, runs (+realtime), signals, encrypted cloud connections (brokers to read, databases to write) |
| `0012`–`0030`, `0033`–`0038` | Community/profiles/billing/themes features |
| `0039_user_docs.sql` | **The cloud-default workspace store**: `user_docs` (per-entity rows, tombstones, server-clock LWW, owner-only RLS, realtime), `user_secrets` (encrypted per-secret vault with `key_version`), `profiles.storage_mode` ('cloud'/'local'), `user_docs_wipe()` RPC for privacy-mode activation. See `docs/cloud-sync.md`. |
| `20260726120000_vault_key_fingerprint.sql` | `user_secrets.key_fingerprint` — records WHICH `NUXT_SECRETS_KEY` sealed each row, so a deployment configured with different key material diagnoses itself (`GET /api/vault/health`) instead of surfacing as a venue rejecting an API call. Additive and nullable; the routes tolerate its absence, so applying it is not deploy-order sensitive. |
| `20260726130000_bot_db_sink.sql` | Bots' DATABASE delivery: `'db'` joins the `bots.delivery` allow-list and `bots.db_sink` (`{connectionId, table}`) names where those rows go. `bots_db_sink_chk` makes "delivers to a database, target unknown" unrepresentable. Deploy-order sensitive in one direction: apply BEFORE shipping the code, or saving a bot with the database output wired fails the old check constraint. |
| `20260726160000_marketplace_assets.sql` | **The marketplace's version history.** `marketplace_assets` is an append-only row per PUBLICATION of a widget, screen or workspace, carrying `root_id`/`parent_id`/`version` (a git-style DAG: an author's own follow-up continues their line, somebody else's remake branches) plus denormalized `author_username` / `origin_author_username` stamps so credit outlives renames and deleted accounts. A trigger freezes every column except `install_count`, `unlisted` and `post_id` — history cannot be rewritten, only added to. `publish_marketplace_asset()` is the sole writer (stamps identity from `auth.uid()`, resolves the lineage, optionally writes the announcement post); `browse_marketplace_assets()` returns one card per creator per lineage; `marketplace_asset_history()` returns the whole chain; `marketplace_asset_install()` hands out the runnable payload and counts the download. `sanitize_asset_payload()` is the publish boundary (code only — prompts and private build history never leave the author), and `asset_preview()` is what catalogue cards and feed posts get instead of code. Also extends `profile_posts.kind` to `screen`/`workspace` and backfills every already-published widget post as v1 of its own lineage. |

After a migration, regenerate/extend `app/types/database.types.ts` (hand-maintained —
match its style).

## 2. Auth configuration (dashboard)

- **Authentication → URL Configuration → Redirect URLs**: add
  `http://localhost:3000/**` (dev) and your production origin (e.g. `https://app.nexow.ai/**`).
- **Authentication → Providers → Email**: enable, keep **Confirm email** ON.
- **Authentication → SMTP Settings — configure a custom SMTP provider.** This is
  required for confirmation + password-reset emails to actually arrive. Supabase's
  built-in email service is demonstration-only: it is rate-limited to ~30 emails/hour
  project-wide and is best-effort, so with **Confirm email** ON but no custom SMTP,
  sign-ups silently never receive their confirmation link. Point it at a real sender
  (Resend / Postmark / SES / etc.) and set the sender address + name. See
  https://supabase.com/docs/guides/auth/auth-smtp.
- **Authentication → Providers → Google**: enable, paste the Google OAuth client
  ID + secret (create them in Google Cloud Console; authorized redirect URI is
  `https://<project-ref>.supabase.co/auth/v1/callback`).

## 3. Environment keys

See `.env.example`. In short:

- `NUXT_PUBLIC_SUPABASE_URL`, `NUXT_PUBLIC_SUPABASE_KEY` — public, inlined into the client at
  build time (must be present in dev **and** the build/CI env).
- `NUXT_SUPABASE_SECRET_KEY` — server-only (email lookup). In dev it comes from `.env`;
  on Cloudflare Workers set it as a runtime secret instead:
  `wrangler secret put NUXT_SUPABASE_SECRET_KEY`.
