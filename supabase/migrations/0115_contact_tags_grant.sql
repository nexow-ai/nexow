-- Table GRANTs the 0105 and 0103 migrations never issued.
--
-- THE 0066/0093 LESSON, A THIRD TIME. RLS and privileges are two different gates and a
-- table has to pass BOTH. 0105 built the whole contact-tags feature — table, indexes,
-- `enable row level security`, three policies, a purge trigger, a realtime publication —
-- and every one of those governs WHICH ROWS a role may touch. None of them grants the
-- role the right to touch the table at all, and Postgres checks that first. So every
-- read, insert and delete from the browser came back:
--
--     42501  permission denied for table profile_contact_tags
--
-- and the feature was unusable for everyone, in a way no policy review would find,
-- because the policies were correct.
--
-- The tell is the wording. A policy REFUSING a write says "new row violates row-level
-- security policy for table …"; a missing grant says "permission denied for table …".
-- Both arrive as 42501, which is worth knowing, because useContactTags reads that code
-- as "you two are not contacts any more" — so this bug reported itself, to the user, as
-- a social-graph problem.
--
-- Grants are additive and idempotent, so this is safe to re-run and safe on a database
-- where Supabase's default privileges happened to cover the table already.
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- 1. profile_contact_tags (0105) — the reported failure
--
-- `authenticated` only, and no UPDATE:
--   * anon is deliberately absent. A tag is private to its owner (0105 § 1), the
--     select policy is `auth.uid() = owner_id`, and a signed-out caller can own
--     nothing — granting it read would widen the surface for exactly zero rows.
--   * every column is part of the primary key, so re-labelling is a delete plus an
--     insert. There is no update policy either; the two agree.
--   * service_role is absent because nothing server-side reads this table. Add it
--     WITH the code that needs it, not in advance — that is how 0093 happened.
--
-- SELECT is also what makes the realtime subscription in useContactTags work: RLS
-- and grants both apply to replication, so without it the channel stays silent and
-- tagging on one device never reaches the others.
-- ---------------------------------------------------------------------------

grant select, insert, delete on table public.profile_contact_tags to authenticated;

-- ---------------------------------------------------------------------------
-- 2. marketplace_activity (0103) — the same omission, not yet reported
--
-- Same shape: RLS on, a read policy for everyone, a realtime publication, no grant.
-- The Discover feed and the live counters read it straight from the browser
-- (useMarketplaceActivity / useMarketplaceLive), so it is one default-privilege
-- difference away from failing identically.
--
-- Read-only, and anon included: the policy is `using (true)` because the stream
-- describes a public marketplace, and Discover renders signed-out. Writes stay out —
-- rows are appended only by the publish/install RPCs, which are security definer.
-- ---------------------------------------------------------------------------

grant select on table public.marketplace_activity to anon, authenticated;
