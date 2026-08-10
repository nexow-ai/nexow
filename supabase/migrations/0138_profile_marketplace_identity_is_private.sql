-- ---------------------------------------------------------------------------------
-- A seller's wallet and signed terms stop being world-readable and self-writable.
--
-- `profiles` has carried marketplace identity since 0081/0087 — the payout wallet and
-- the signed seller terms — under grants written in 0001/0006 for a table that held
-- nothing but a display name:
--
--     create policy "Profiles are viewable by everyone" ... using (true);
--     grant select, insert, update on table public.profiles to authenticated;
--     grant select on table public.profiles to anon;
--
-- Two consequences, neither intended by the migrations that added the columns:
--
--   * READ. Every account's `payout_wallet` is public. 0111 states the opposite in a
--     comment justifying SECURITY DEFINER on `marketplace_royalty_chain` — "an
--     upstream author's payout wallet is not public, and the caller needs the SPLIT,
--     not the directory" — and that has never been true. A Solana address is not a
--     secret, but a complete username→address directory is a different object than an
--     address: it links every account to its on-chain balance and history, including
--     accounts that set a wallet and never listed anything.
--
--   * WRITE. `accept_marketplace_terms` (0087) is the intended path and validates
--     shape, but a table-level UPDATE grant covers the columns it writes, so any
--     account can PATCH its own `marketplace_terms_version`, `_wallet`, `_signature`
--     and `_signed_at` to whatever it likes. A terms record its own subject can author
--     is not evidence that anyone accepted anything — which is the entire reason to
--     keep one.
--
-- Both are the same defect as 0137: a table-level grant that predates the sensitive
-- columns, with the real rule living in an RPC the client is not obliged to use.
-- Fixed the same way — privileges narrowed to a WHITELIST, so the next column added
-- here is private until someone says otherwise.
-- ---------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------------
-- 1. The private set.
-- ---------------------------------------------------------------------------------

-- Kept as a function rather than repeated three times below: the whole point is that
-- these five names are decided in one place.
create or replace function public.profile_private_columns()
returns text[]
language sql
immutable
as $$
  select array[
    'payout_wallet',
    'marketplace_terms_version',
    'marketplace_terms_wallet',
    'marketplace_terms_signature',
    'marketplace_terms_signed_at'
  ]::text[];
$$;

comment on function public.profile_private_columns() is
  'The profiles columns that are neither readable nor writable by anon/authenticated: marketplace identity. Read them with my_marketplace_identity(); write them with accept_marketplace_terms() or the publish path.';

-- ---------------------------------------------------------------------------------
-- 2. Narrow the grants.
-- ---------------------------------------------------------------------------------

-- Postgres will not let a column-level REVOKE cut into a table-level grant, so the
-- table-level privilege goes first and the columns are handed back individually.
revoke select, insert, update on table public.profiles from authenticated;
revoke select on table public.profiles from anon;

do $$
declare
  v_private text[] := public.profile_private_columns();
  v_col     text;
begin
  for v_col in
    select column_name
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'profiles'
     order by ordinal_position
  loop
    if v_col = any (v_private) then
      continue;
    end if;

    execute format('grant select (%I) on table public.profiles to anon, authenticated', v_col);
    execute format('grant insert (%I) on table public.profiles to authenticated', v_col);

    -- `id` identifies the row; it is the one public column nobody may repoint.
    if v_col <> 'id' then
      execute format('grant update (%I) on table public.profiles to authenticated', v_col);
    end if;
  end loop;
end $$;

-- service_role is untouched on purpose: the publish path, the royalty chain and the
-- terms RPC all run as the owner and must keep reading and writing these columns.

-- ---------------------------------------------------------------------------------
-- 3. Give the owner their own values back.
-- ---------------------------------------------------------------------------------

-- Column privileges are role-wide, not row-wise, so revoking `payout_wallet` from
-- `authenticated` takes it from its owner too. That is the one thing the app
-- legitimately needs — the share dialog prefills the wallet from the last listing and
-- the seller-setup flow compares the signed terms version — so it comes back through
-- a function that can be scoped to a single row, which a column grant cannot.
create or replace function public.my_marketplace_identity()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'payoutWallet', p.payout_wallet,
        'termsVersion', p.marketplace_terms_version,
        'termsWallet', p.marketplace_terms_wallet,
        'termsSignedAt', p.marketplace_terms_signed_at,
        -- The signature itself is deliberately NOT returned. Nothing in the client
        -- verifies or re-sends it; it is evidence held for the operator, and a value
        -- no caller needs is a value no caller should be handed.
        'termsSigned', p.marketplace_terms_signature is not null
      )
      from public.profiles p
      where p.id = (select auth.uid())
    ),
    '{}'::jsonb
  );
$$;

comment on function public.my_marketplace_identity() is
  'The caller''s own marketplace identity (payout wallet + terms state). Returns {} when signed out. The columns behind it are not selectable directly (0138).';

revoke execute on function public.my_marketplace_identity() from anon;
grant execute on function public.my_marketplace_identity() to authenticated;

-- ---------------------------------------------------------------------------------
-- 4. The same boundary on the websocket.
-- ---------------------------------------------------------------------------------

-- `profiles` has been in the `supabase_realtime` publication since 0029, with no
-- column list — so every UPDATE replicates the whole row and the private columns
-- would keep going out over the socket after §2 took them off the REST surface.
-- Narrowed to the same whitelist, derived from the same function so the two can
-- never disagree.
--
-- The full public set, not a minimal one: `useProfileRealtime` spreads the incoming
-- row over the cached profile, so any public column that stops being replicated is a
-- field that silently stops updating live.
do $$
declare
  v_cols text;
begin
  if current_setting('server_version_num')::int < 150000 then
    raise warning 'profiles: publication column lists need PG15+; realtime still replicates the payout wallet and seller terms';
    return;
  end if;

  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into v_cols
    from information_schema.columns
   where table_schema = 'public'
     and table_name = 'profiles'
     and not (column_name = any (public.profile_private_columns()));

  if exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'profiles'
  ) then
    execute 'alter publication supabase_realtime drop table public.profiles';
  end if;

  execute format('alter publication supabase_realtime add table public.profiles (%s)', v_cols);
end $$;

notify pgrst, 'reload schema';
