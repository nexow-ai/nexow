# Supabase setup (accounts, auth, profiles, cloud sync)

These migrations back the auth + profile + cloud-sync feature. Apply them to your
Supabase project, then configure auth providers and environment keys.

## 1. Apply the schema

Either paste each file in the Supabase **SQL editor** (in order), or use the CLI:

```bash
supabase db push        # applies supabase/migrations/*.sql in order
```

| File | Creates |
| --- | --- |
| `0001_profiles.sql` | `profiles` table + RLS + `handle_new_user` trigger |
| `0002_storage.sql`  | `avatars`, `banners` (public) and `sync` (private) buckets + policies |
| `0003_email_lookup.sql` | `email_lookup()` — service-role-only email existence check |
| `0004_user_sync.sql` | `user_sync` table + `sync_push()` compare-and-swap RPC |
| `0005_user_sync_grants.sql` | `user_sync` SELECT grant + `sync_push()` SECURITY DEFINER fix |
| `0006_profile_storage_grants.sql` | `profiles` + Storage grants for avatar/banner uploads |
| `0007_username_claim.sql` | `username` format + case-insensitive uniqueness, `handle_new_user` seeds the handle from sign-up metadata, `username_available()` availability check |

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
