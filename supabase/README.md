# Supabase setup (accounts, auth, profiles, cloud storage)

These migrations back auth, profiles, community, bots, billing and — since the
cloud-default rewrite — the per-entity workspace storage. Apply them to your Supabase
project, then configure auth providers and environment keys.

## 1. Apply the schema

Either paste each file in the Supabase **SQL editor** (in order), or use the CLI:

```bash
bun run db:push         # = supabase db push --remote: applies supabase/migrations/*.sql in order
```

Supabase CLI v3 aims `db push` (and `db pull`, `migration list/repair`, `gen types`) at
the **local stack** unless you pass `--remote`. The local stack on `:54322` belongs to a
different app, so a bare `supabase db push` fails with `DbPushMissingLocalError`. Never run
the `migration repair --status reverted …` it suggests: that rewrites the other app's
history. Append `--dry-run` to preview a push.

Highlights (the files are self-documenting; numbering is strictly ordered, `0031` is a
deliberate gap — never reuse a version key). Every migration uses the four-digit
sequence: a stretch of them briefly carried CLI-style `<timestamp>_` names and was
renamed to `0050`–`0062` in the same order, so **new migrations continue the numbers (next is `0100` after `0099`),
never `supabase migration new`** (which would mint a timestamp again):

| File | Creates |
| --- | --- |
| `0001_profiles.sql` | `profiles` table + RLS + `handle_new_user` trigger |
| `0002_storage.sql`  | `avatars`, `banners` (public) and `sync` (private, legacy) buckets + policies |
| `0003_email_lookup.sql` | `email_lookup()` — service-role-only email existence check |
| `0004`–`0005`, `0011`, `0032`, `0035` | LEGACY snapshot sync (`user_sync`, `sync_push()` CAS, `sync_credentials` vault, realtime nudge). Retired from the app 2026-07 but KEPT read-only: first cloud-mode login migrates the old snapshot into `user_docs` (`app/sync/migrateLegacy.ts`). Drop only after all users have migrated. |
| `0007_username_claim.sql` | `username` format + uniqueness, `handle_new_user` seeds the handle, `username_available()` |
| `0008`–`0010`, `0016`, `0019` | Bots: specs, runs (+realtime), signals, encrypted cloud connections (brokers to read, databases to write) |
| `0012`–`0030`, `0033`–`0038`, `0050`–`0052` | Community/profiles/billing/themes features (`0050`–`0052` refine profile search, notification dedupe and mention/reply handling) |
| `0039_user_docs.sql` | **The cloud-default workspace store**: `user_docs` (per-entity rows, tombstones, server-clock LWW, owner-only RLS, realtime), `user_secrets` (encrypted per-secret vault with `key_version`), `profiles.storage_mode` ('cloud'/'local'), `user_docs_wipe()` RPC for privacy-mode activation. See `docs/cloud-sync.md`. |
| `0053_workspace_layouts.sql` + `0062_workspace_layouts_cas.sql` | **The layout store**: `workspace_layouts` — one jsonb row per user written DIRECTLY by the client and streamed back over Realtime, replacing the layout's ride on the generic `user_docs` channel (whose silent death could strand a workspace in memory only). `0062` adds the compare-and-set writer + a distinct echo-suppression key, closing the two-device divergence where `rev` doubled as both the precondition and the echo filter. |
| `0054`–`0058` | Widget discovery + marketplace catalogue v1: artifact metadata (description/category/tags) in the sanitizer, `search_widget_posts` / `browse_widget_posts` / `browse_widget_connectors`, plus the two backfills that gave already-published widget posts their metadata and connector lists. |
| `0059_vault_key_fingerprint.sql` | `user_secrets.key_fingerprint` — records WHICH `NUXT_SECRETS_KEY` sealed each row, so a deployment configured with different key material diagnoses itself (`GET /api/vault/health`) instead of surfacing as a venue rejecting an API call. Additive and nullable; the routes tolerate its absence, so applying it is not deploy-order sensitive. |
| `0060_bot_db_sink.sql` | Bots' DATABASE delivery: `'db'` joins the `bots.delivery` allow-list and `bots.db_sink` (`{connectionId, table}`) names where those rows go. `bots_db_sink_chk` makes "delivers to a database, target unknown" unrepresentable. Deploy-order sensitive in one direction: apply BEFORE shipping the code, or saving a bot with the database output wired fails the old check constraint. |
| `0061_marketplace_assets.sql` | **The marketplace's version history.** `marketplace_assets` is an append-only row per PUBLICATION of a widget, screen or workspace, carrying `root_id`/`parent_id`/`version` (a git-style DAG: an author's own follow-up continues their line, somebody else's remake branches) plus denormalized `author_username` / `origin_author_username` stamps so credit outlives renames and deleted accounts. A trigger freezes every column except `install_count`, `unlisted` and `post_id` — history cannot be rewritten, only added to. `publish_marketplace_asset()` is the sole writer (stamps identity from `auth.uid()`, resolves the lineage, optionally writes the announcement post); `browse_marketplace_assets()` returns one card per creator per lineage; `marketplace_asset_history()` returns the whole chain; `marketplace_asset_install()` hands out the runnable payload and counts the download. `sanitize_asset_payload()` is the publish boundary (code only — prompts and private build history never leave the author), and `asset_preview()` is what catalogue cards and feed posts get instead of code. Also extends `profile_posts.kind` to `screen`/`workspace` and backfills every already-published widget post as v1 of its own lineage. |
| `0063_widget_build_jobs_cancel.sql` | Cancellable, idempotent widget builds: `turn_id` + `cancelled_at` on `widget_build_jobs`, terminal `'cancelled'` status, and security-definer `cancel_widget_build` / `ack_widget_build` RPCs. Stop no longer requeues/recharges a turn, and a lease-expiry rescue cannot append a duplicate version after the client already persisted the result. |
| `0064_widget_build_jobs_byok.sql` | BYOK/private-mode build presence: `widget_build_jobs.byok` plus `start_byok_widget_build` / `reap_expired_byok_builds`. Browser-run turns never hit the server proxy, so without a marker peers show a false "interrupted" card and can start a second paid turn; the sweep must never claim these rows (no key to re-run them). |
| `0065_artifact_sanitize_at_rest.sql` | Close the raw-artifact leak: sanitize widget `profile_posts.artifact` on write (trigger + backfill) so private prompts/usage never sit in an anon-readable table; freeze published artifacts and narrow the UPDATE grant so PostgREST cannot rewrite code or forge `install_count`. |
| `0066_reap_byok_builds_grant.sql` | Grant `service_role` execute on `reap_expired_byok_builds()` (0064 revoked PUBLIC but omitted the grant, so the widgets:build sweep logged permission denied every minute). |
| `0067_marketplace_install_dedupe.sql` | Count marketplace installs from unique `(asset_id, installer_id)` rows so `install_count` cannot be inflated by anon spam or reinstalls; anonymous callers still receive the payload but do not move ranking. |
| `0102_widget_publish_scope.sql` | Widget publish scope: authors can include build history and chat in a listing without leaking private prompts into the public artifact. |
| `0103_asset_social_and_lineage.sql` | Marketplace social surface: indexed `lineage_id` / forks, per-viewer view counts, always-on listing posts (`feed_listed`), and `marketplace_activity` for the public activity feed. |
| `0158_widget_direct_shares_private_prompt.sql` | Private widget shares (`0156`) stop carrying the sender's prompt: existing rows are cleared, a check keeps `prompt` null, `share_widget_direct` no longer writes it (nor uses it as a fallback title) and `accept_widget_share` files the recipient's copy with an empty prompt. The column stays so clients built against `0156` keep working; not deploy-order sensitive. |
| `0159_widget_direct_share_icon.sql` | A private share carries the widget's chosen icon (the head's `icon`, `app/widgets/widgetIcon.ts`). `widget_direct_shares.icon` is filled by a BEFORE INSERT trigger from the sender's head (sanitized by `sanitize_widget_icon`, client values replaced), and an AFTER UPDATE trigger puts it on the recipient's copy when they accept — triggers, so it composes with any version of `share_widget_direct` / `accept_widget_share` (0158 rewrites both). Additive; clients without it keep the default icon. |
| `0160_asset_media_url_check.sql` | Fix `sanitize_asset_media_item` (0087): its URL pattern used a `{3,1000}` bound, above Postgres' 255 limit, so ANY gallery item raised 2201B and failed the publish. Same rule, with the length checked apart from the pattern. |
| `0161_user_docs_live_index.sql` | Partial index `user_docs_user_live_updated_idx` on live (`deleted = false`) rows for the cold boot's live-only scan — skips stepping past tombstones. |
| `0162_purge_user_doc_tombstones.sql` | `purge_user_doc_tombstones(retention_days)` — drops tombstones older than the retention floor so long-lived accounts stop carrying every deleted doc forever. |
| `0163_perf_samples.sql` | Anonymous `perf_samples` (+ summary view) for RUM / Core Web Vitals. Service-role only; no user identifiers. |
| `0164_workspace_layouts_service_role.sql` | Grant `select, update` on `workspace_layouts` to `service_role`. Background Copilot runs read and edit the canvas there (0053 granted only `authenticated`), and without the grant every read failed with 42501, so the run reported "no workspace" over a full canvas. Additive; deploy before or after the app. |
| `0166_widget_apps.sql` | **Widget apps — a widget's own backend.** `widget_app_deployments` (one per lineage × deployer: manifest snapshot, plan limits, sweep lease/health, `script_name` = `w-<id>`), `widget_app_jobs`, `widget_app_runs`, `widget_app_rows` + `widget_app_quota` (ctx.db: collections of jsonb documents, tombstones, plan row cap), `widget_app_members`, `widget_app_secrets` (service-role only, no client policy), `widget_app_payments`, `widget_app_usage`, `widget_app_signals`. Every table RLS-enabled, SELECT-only policies; the one `authenticated` RPC is `widget_app_join`. Reads of `widget_app_rows` are gated by `private.can_read_app_rows` from the manifest's `collections.<name>.read`; `widget-app:<id>:<channel>` private topics are authorized on `realtime.messages` by `private.widget_app_topic` / `can_join_widget_app_channel` / `can_publish_widget_app_channel` (never raise — 0129). Service-role RPCs: `widget_app_canonical`, `widget_app_role`, `resolve_widget_app`, `widget_app_rows_put/delete/find/count` (bounded `where` DSL), `widget_app_usage_bump`; `widget_app_info` for anon+authenticated discovery. Publication: signals, members, deployments, runs (NOT rows). Also: `bots.migrated_to` / `agent_deployments.migrated_to` + `'migrated'` pause reason, `'widget-app'` in `ai_usage_events_kind_check`, and `sanitize_widget_files` re-bounded to 48 files / 300k chars per file. Additive; deploy before the app. |
| `0167_camera_roll.sql` | Private `camera-roll` bucket and a `camera_roll` index for the camera widget (kind, filter, duration, storage path). Owner-folder reads and uploads; deleting the account drops the rows, and `account_storage_objects` lists the bucket. Additive; deploy before the app. |
| `0168_widget_build_progress.sql` | `widget_build_jobs.progress jsonb` — a live checkpoint of the running turn's transcript (`{ events, at }`, see `app/codegen/turnEvents.ts`), written throttled by the generate route and the `widgets:build` sweep so a detached or cross-device build shows what it is doing instead of a spinner. Mirrors `copilot_runs.progress` (0150). Service-role writes; RLS unchanged (owner SELECT from 0042 scopes realtime). Additive; deploy before the app. |
| `0169_widget_build_pending_tool.sql` | `widget_build_jobs.pending_tool jsonb` — a `run_js` call the server-side loop parked for the user's TAB to execute (`{ toolUseId, name, input, askedAt, result?, answeredAt? }`, see `app/codegen/replTool.ts`); the tab answers through `/api/widgets/jobs/:id/tool-result` and the loop polls the row (`server/utils/widgetBrowserTool.ts`). Mirrors `copilot_runs.pending_confirm` (0150). Service-role writes; the owner's RLS SELECT (0042) scopes realtime. Additive; deploy before the app. |
| `0170_phones.sql` | Phones (a Twilio number + a Genymotion cloud Android device per row): `phones` (status/power/provider ids/metering cursor/lease, owner read, service-role write, realtime) and `phone_messages` (inbound SMS, deduped on the Twilio MessageSid). Adds `'phone'` to the `ai_usage_events` kind check (keeping `'widget-app'` from `0166_widget_apps`, so the list is whole whichever lands first) (device minutes and number rent settle through the credit ledger) and makes `user_docs_wipe()` refuse while a phone still holds a provider id. **Apply BEFORE deploying the app** — without the kind, every phone settle fails and the hold sweep breaks for everyone (the 0036 incident). |
| `0171_virtual_machines.sql` | Insert PC: `virtual_machines` (owner-read, service-role writes, realtime), `accept_vm_terms()` on `credit_accounts`, and `debit_credits()` for minute-by-minute metering that cannot drive the balance negative. Adds `'vm'` to the `ai_usage_events` kind check. Additive; deploy before the app. |
| `0172_usage_kinds.sql` | Recreate `ai_usage_events_kind_check` with every kind (`widget-app`, `phone`, `vm`). 0170 and 0171 each replace that check, so a database that applied 0171 before 0170 would otherwise lose `vm`. Additive; deploy before the app. |
| `0174_game_scores.sql` | **Game leaderboards — the server side of `ctx.scores`.** `game_boards` (one per game key: `max_score` bound, `disabled` switch; service-role edits) and `game_scores` (one row per game × player: all-time best + this ISO week's best, `plays`), both RLS-enabled with no policy and no client grant. The game key is the widget's lineage id (else its widget id, see `app/widgets/scores.ts`). `submit_game_score` (authenticated) checks the score shape (integer, 0..`max_score`), a 12/min + 300/h per-player cap through `hit_rate_limit` (0100), and that the caller holds a live widget head with that lineage/id or the lineage is published; `game_scores_board` (anon + authenticated) returns the top N, the caller's rank and the player count in one read, `game_scores_top` / `game_scores_me` are views of it. Blocks hide players both ways; deleted accounts cascade. Scores are client-reported: bounds and rate limits contain forgery, they cannot prevent it. Additive; deploy before or after the app. |
| `0179_dao_core.sql` | **Nexow DAO core (on-chain governance index).** The DAO runs on Solana (SPL Governance / Realms v3); these tables index it and hold what the chain does not. `dao_members` (a Nexow account ↔ a Phantom-verified wallet; target vs minted soulbound NXREP weight; `user_id` is **set null** on account deletion so the sync can still revoke the weight), `dao_proposals` (committed content + `payload_hash`, which is also in the on-chain `descriptionLink`; a trigger makes the content immutable once out of `draft` and final states final), `dao_votes` (mirror of on-chain votes; unique per (proposal, wallet) and (proposal, voter) — one Nexow-sponsored vote per person), `dao_effects` (off-chain effects applied once), `dao_params` (`dao_fee_bps` capped at 500 in a check; `treasury_owner`), `dao_leases`. Adds notification types `dao_result`/`dao_bounty`/`dao_alert` (full list) + `profile_notifications.dao_proposal_id`, trigger-written. Clients write nothing; RPCs are service-role only. Realtime on proposals + votes. Additive; the app treats the tables as optional (PGRST205 → DAO off). |
| `0180_dao_treasury.sql` | **DAO credits pool + marketplace DAO fee leg.** `dao_credit_pool` (one row: `balance`, `reserved`) and `dao_credit_pool_ledger`; `dao_contribute_credits` (refuses — rather than shortens — a contribution larger than the available balance, then `debit_credits`), `dao_pool_reserve` / `dao_pool_release` (bounty earmarks), `dao_pool_payout` (pool → a `'dao'` credit lot via `grant_credits`), all idempotent and service-role only. Adds `'dao'` to `credit_lots_source_check` and `ai_usage_events_kind_check` (full lists) and to the `marketplace_order_payouts` kind check; re-states `create_marketplace_order` with a DAO leg — a **buyer-side surcharge** of `dao_fee_bps` to the on-chain treasury, on top of the price (seller + royalties unchanged). Default fee 0, so checkout is unchanged until a revenue-share proposal passes — apply in either order relative to the app, but **after 0179** (the order RPC reads `dao_params`), and the app that understands `'dao'` legs must be live before any fee proposal can pass. |
| `0181_dao_bounties.sql` | **DAO bounties.** `dao_bounties` (funding → open → claimed → submitted → paying → paid / cancelled; claimant set null on deletion), public read, service-role writes, realtime; trigger-written `dao_bounty` notifications (payout to the claimant, submission to the author). Additive. |
| `0197_community_live.sql` | **Community live.** Counters on `profile_posts`: `reaction_counts` (emoji → count) / `reaction_total` (trigger `profile_post_reactions_count`, one-statement backfill) and `counts_rev`, bumped whenever any counter moves (clients keep the higher rev); `profile_posts_zero_counters` starts every new post at zero, and none of the three is in the authenticated UPDATE grant. Reactions get a server `created_at` stamp, a 30/min + 500/h rate guard and an emoji-shape check (`NOT VALID`). Activity is broadcast on the PRIVATE topic `community:live` (event `activity`) by `private.community_live_emit`, security definer and wrapped so it never fails a write: public posts only, ids + counts only (`edit` alone carries the body), cascaded deletes silent, a per-actor window plus a sharded global budget (`private.community_live_settings`: `enabled`, `global_per_sec`, `actor_per_10s`). Row-level `*_zz_live` triggers are deferred constraint triggers so the counters in the payload are final. `realtime.messages` gets SELECT-only policies for the topic (no INSERT: clients cannot forge events). `community_feed` keeps its 7-arg signature and appends the three counters; new `community_trending`, `community_trending_tags`, `community_live_config`. Additive; the client falls back to legacy listeners until it is applied. |
| `0201_community_rate_guard_attempts.sql` | **Rate guards a client can't step around.** `private.community_rate_guard` stamps `created_at := now()` for client roles (authenticated / anon; service role keeps its date), so a backdated row can't dodge the count and a future one can't pin itself to the top of a feed or hold a comment's edit window open. Every insert also spends an attempt in `hit_rate_limit` buckets (`guard:<table>:<author>:m/h`, same caps), so like/unlike loops stop at the cap instead of never accumulating. Official exemption (0176) kept. `private.keep_created_at` pins `created_at` on UPDATE for comments, chat rooms and posts. |
| `20261129120000_widget_app_agents.sql` | **Declared agents in widget apps.** `widget_app_jobs_name_shape` also accepts `agent:<key>` (a scheduled agent's job row; the prefix cannot collide with a declared job name), `widget_app_runs_trigger_check` adds `'agent'` (a declared agent's run, which fills the AI columns 0166 reserved: `summary`, `events`, `usage`, `model`), and `widget_app_runs_events_size` bounds `events` at 128 KB. Additive; apply before deploying the app — without it, deploying a scheduled agent fails the jobs upsert. |

After a migration, regenerate/extend `app/types/database.types.ts` (hand-maintained —
match its style).

## 2. Auth configuration (dashboard)

- **Authentication → URL Configuration → Redirect URLs**: add every origin the
  app is served from (OAuth / magic-link return targets). Today that is:
  - `http://localhost:3000/**` (local `bun run dev`)
  - `https://x-dev.nexow.ai/**` (Worker env `dev`)
  - `https://x-stg.nexow.ai/**` (Worker env `stg`)
  - `https://x.nexow.ai/**` (production)
  - Site URL should stay the production origin (`https://x.nexow.ai`). Missing
    preview origins make Google / magic-link bounce to production after sign-in
    on x-dev / x-stg (#194 §2).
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

## 3. One Supabase project for every environment (today)

**x-dev, x-stg and production share the same Supabase project** (the URL in
`NUXT_PUBLIC_SUPABASE_URL`). Consequences:

- Testing on x-dev reads and writes **real production data** (layouts, `user_docs`,
  the credentials vault). A buggy dev build can corrupt production rows.
- Every migration lands straight in production — there is nowhere to try one first.
- Auth is shared, which is why x-dev OAuth needs its own Redirect URL (section 2)
  and still bounces to the production Site URL when that list is incomplete.
- Server crons are disabled on the dev/stg Workers (`wrangler.jsonc`) partly so
  preview deployments do not act on production data; detached Copilot runs therefore
  never resume on x-dev.

A separate project per environment (with its own keys in the deploy secrets and
the same migrations applied) is the long-term fix (#194 §3). Until then, treat
x-dev as production data with a different frontend build.

## 4. Environment keys

`.env` is committed encrypted with git-crypt. On a new machine, install git-crypt and run `git-crypt unlock ~/.config/git-crypt/nexow.ai/nexow.key` once. The working tree stays plaintext; the committed blob is ciphertext. See `.env.example`. In short:

- `NUXT_PUBLIC_SUPABASE_URL`, `NUXT_PUBLIC_SUPABASE_KEY` — public, inlined into the client at
  build time (must be present in dev **and** the build/CI env).
- `NUXT_SUPABASE_SECRET_KEY` — server-only (email lookup). In dev it comes from `.env`;
  on Cloudflare Workers set it as a runtime secret instead:
  `wrangler secret put NUXT_SUPABASE_SECRET_KEY`.
- `SUPABASE_DB_URL` (optional CI secret) — Postgres URL used by
  `scripts/check-migration-drift.ts` so a PR that adds a migration fails when the
  live project has not applied it yet.
