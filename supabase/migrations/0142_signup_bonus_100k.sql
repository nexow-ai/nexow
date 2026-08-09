-- Raise the one-time signup credit grant from 10_000 → 100_000 so it matches the
-- auth-wall pitch ("100,000 FREE CREDITS") and is enough to open a real widget
-- build. Soft-reserves for Sonnet/Opus land around 70k–140k; the old 10k grant
-- failed the credit gate on the first prompt (available < minReserve / too little
-- left for minOutputTokens after the input half).
--
-- MUST stay in lockstep with SIGNUP_BONUS_CREDITS in app/billing/plans.ts.

create or replace function public.grant_signup_credits()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.grant_credits(new.id, 100000, 'signup', 30, null, 'signup:' || new.id::text, null,
    jsonb_build_object('reason', 'signup_bonus'));
  return new;
end;
$$;

-- Top-up anyone who already received the old 10k signup lot and has not been
-- bumped. Idempotent on 'signup_bonus_100k:'||user_id so a re-run is a no-op.
-- Source 'promo' (not 'signup'): the original signup lot stays the provenance
-- of the first grant; this is the advertised-amount correction.
do $$
declare
  u record;
begin
  for u in
    select distinct l.user_id
    from public.credit_lots l
    where l.source = 'signup'
      and l.amount = 10000
      and coalesce(l.meta->>'reason', '') in ('signup_bonus', 'signup_bonus_backfill')
      and not exists (
        select 1 from public.credit_lots x
        where x.user_id = l.user_id
          and x.idempotency_key = 'signup_bonus_100k:' || l.user_id::text
      )
  loop
    perform public.grant_credits(
      u.user_id,
      90000,
      'promo',
      30,
      null,
      'signup_bonus_100k:' || u.user_id::text,
      null,
      jsonb_build_object('reason', 'signup_bonus_100k_bump')
    );
  end loop;
end;
$$;

-- Guest AI budget on live screens was "half the signup grant". Keep that ratio.
alter table public.screen_collab_sessions
  alter column ai_budget_credits set default 50000;
