-- Re-denominate the credit: 1 credit was ONE Sonnet-4.6 output token of provider cost
-- ($0.000015); it is now FIFTY ($0.00075). See TOKENS_PER_CREDIT in app/codegen/credits.ts.
--
-- Why: a widget turn re-sends ~100k prompt tokens and writes several thousand, so at one
-- token per credit a single build cost 40–60k credits and the 100,000-credit welcome grant
-- was gone after two conversations. At fifty tokens per credit a build is ~600–1,200
-- credits: 1k ≈ one build, 100k ≈ a hundred.
--
-- The code change alone would leave every STORED amount fifty times too large (a 2,500
-- balance would suddenly buy two builds instead of a twentieth of one), so this migration
-- divides every credit-denominated column by 50 — once, guarded by a marker row — and
-- then re-recomputes the two ledger invariants from their sources rather than rounding
-- them independently:
--
--   credit_accounts.balance = Σ credit_lots.remaining
--   credit_accounts.held    = Σ credit_holds.amount where status = 'active'
--
-- Lots and holds round UP (an in-flight hold must still cover its generation; a lot must
-- keep its `amount > 0` check), spend rounds up (never under-bill), audit rows round to
-- nearest. The welcome grant stays 100,000 (grant_signup_credits is unchanged): every
-- account that received the welcome lot in old units (= 2,000 new) is topped up with the
-- 98,000-credit difference as a promo lot, so existing users hold the same hundred-build
-- welcome new signups get, minus only what they actually spent. Idempotent on
-- 'signup_repeg_50x:'||user_id.
--
-- MUST NOT run twice — a second pass would halve everything again. The marker table is
-- the guard; `supabase db push` records the migration as well.

create table if not exists public.credit_unit_migrations (
  key        text primary key,
  applied_at timestamptz not null default now()
);
revoke all on table public.credit_unit_migrations from public, anon, authenticated;

do $$
declare
  v_factor constant bigint := 50;
  u record;
begin
  if exists (select 1 from public.credit_unit_migrations where key = 'repeg_50x') then
    raise notice 'credit re-peg 50x already applied; skipping';
    return;
  end if;

  -- 1. Grants and their unspent remainder. amount > 0 is a table check.
  update public.credit_lots
     set amount    = greatest(1, ceil(amount::numeric / v_factor)::bigint),
         remaining = ceil(remaining::numeric / v_factor)::bigint;

  -- 2. Holds: reserved worst case + the two-phase settle columns. amount > 0 is a check.
  update public.credit_holds
     set amount         = greatest(1, ceil(amount::numeric / v_factor)::bigint),
         pending_actual = case when pending_actual is null then null
                               else ceil(pending_actual::numeric / v_factor)::bigint end,
         settled_amount = case when settled_amount is null then null
                               else ceil(settled_amount::numeric / v_factor)::bigint end;

  -- 3. The account row, recomputed from its sources so the invariants hold exactly.
  update public.credit_accounts a
     set balance = coalesce((select sum(l.remaining) from public.credit_lots l where l.user_id = a.user_id), 0),
         held    = coalesce((select sum(h.amount) from public.credit_holds h
                               where h.user_id = a.user_id and h.status = 'active'), 0);

  -- 4. Audit trails: sign-preserving, nearest. balance_after is a snapshot, not a source.
  update public.credit_ledger
     set amount        = sign(amount) * round(abs(amount)::numeric / v_factor)::bigint,
         balance_after = round(balance_after::numeric / v_factor)::bigint;

  -- 5. Spend events (the Usage tab recomputes credits client-side from `usage`, so this
  --    column is audit): round up, never under-record a spend.
  update public.ai_usage_events
     set credits = ceil(credits::numeric / v_factor)::bigint;

  -- 6. Stripe history (credits a payment granted; 0 = none).
  update public.billing_transactions
     set credits = round(credits::numeric / v_factor)::bigint;

  -- 7. Badge rewards already paid (credits > 0 is a check); the constants in
  --    app/utils/reputation.ts were divided by the same factor.
  update public.badge_rewards
     set credits = greatest(1, round(credits::numeric / v_factor)::bigint);

  -- 8. Live-screen guest AI budgets and what they have spent.
  update public.screen_collab_sessions
     set ai_budget_credits = ceil(ai_budget_credits::numeric / v_factor)::bigint,
         ai_spent_credits  = ceil(ai_spent_credits::numeric / v_factor)::bigint;

  -- 9. Welcome top-up: anyone who got the welcome lot in old units receives the
  --    difference up to the new 100,000. Source 'promo' so the original signup lot stays
  --    the provenance of the first grant (same pattern as 0142). Priority 30 = the
  --    signup band, so it burns before purchased credits.
  for u in
    select distinct l.user_id
      from public.credit_lots l
     where l.source = 'signup'
       and not exists (
         select 1 from public.credit_lots x
          where x.user_id = l.user_id
            and x.idempotency_key = 'signup_repeg_50x:' || l.user_id::text
       )
  loop
    perform public.grant_credits(
      u.user_id,
      98000,
      'promo',
      30,
      null,
      'signup_repeg_50x:' || u.user_id::text,
      null,
      jsonb_build_object('reason', 'signup_bonus_repeg_50x')
    );
  end loop;

  insert into public.credit_unit_migrations (key) values ('repeg_50x');
end;
$$;

-- Guest AI budget on live screens: was 50,000 one-token credits (≈ half a build);
-- 1,000 fifty-token credits is the same money and now reads as "about one build".
alter table public.screen_collab_sessions
  alter column ai_budget_credits set default 1000;
