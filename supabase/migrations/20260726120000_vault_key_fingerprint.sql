-- ---------------------------------------------------------------------------------
-- Vault key fingerprint: which NUXT_SECRETS_KEY actually wrote each row.
--
-- 0039 baked in `key_version` for a DELIBERATE rotation. What it can't express is
-- the accidental one: two deployments (a dev worker and a laptop, a staging and a
-- prod worker) configured with DIFFERENT key material against the SAME Supabase
-- project. Rows written by one are undecryptable by the other, and AES-GCM reports
-- that as an indistinguishable auth-tag failure — the same error a corrupt row
-- gives. Downstream, the secret is simply absent, the connection behind it fails
-- with a venue-shaped `400 "Missing <Venue> API key"`, and the venue takes the
-- blame for a deployment misconfiguration.
--
-- `key_fingerprint` makes that self-describing. It is NOT the key and not a hash of
-- the key that a rainbow table helps with: it is the first 8 hex chars of
-- SHA-256("nexow:vault-key-fingerprint:v1" || SHA-256(material)) — domain-separated,
-- double-hashed, then truncated to 32 bits. It identifies WHICH key, and nothing
-- else about it. Compare it against a deployment's own fingerprint
-- (GET /api/vault/health) and a mismatch names itself in seconds.
--
-- Nullable: rows written before this migration keep NULL and read as "unknown".
-- Every subsequent write stamps it, so the fleet self-populates.
-- ---------------------------------------------------------------------------------

alter table public.user_secrets
  add column if not exists key_fingerprint text;

comment on column public.user_secrets.key_fingerprint is
  'Truncated, domain-separated double hash identifying the NUXT_SECRETS_KEY that encrypted this row. Not a secret. NULL for rows written before the column existed.';
