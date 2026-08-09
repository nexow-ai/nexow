-- ---------------------------------------------------------------------------------
-- The seller-terms signature stops being decorative.
--
-- 0087 wrote the acceptance down. What it never did was check it: the only test the
-- signature faced was `length(p_signature) >= 32`, so any 32-character string was
-- filed as proof that the holder of a payout key agreed to be paid at it. 0138 shut
-- the side door (a table-level UPDATE grant let the columns be PATCHed directly,
-- skipping even that), which left this function as the sole way in — and made its
-- weakest check the whole guarantee.
--
-- Verification cannot happen here. A Solana address is an ed25519 public key and
-- Postgres has no primitive for that (pgcrypto does PGP signatures, not raw
-- ed25519), so the check lives in `server/api/marketplace/terms.post.ts`, which
-- rebuilds the signed message from the caller's own account id and verifies it with
-- tweetnacl before writing anything.
--
-- This migration is the other half of that: the database must stop taking the claim
-- from anyone who has not been through the check. Two changes.
--
--   1. The function takes an explicit `p_user`. It used to read `auth.uid()`, which
--      is null under the service role — the identity now arrives from the verified
--      session on the server rather than from the connection.
--   2. Execute is revoked from `authenticated`. Being SECURITY DEFINER never made
--      this function safe to call; it made it safe to call CORRECTLY. Only
--      `service_role` can now, which means only the route that verified the
--      signature can.
--
-- The old three-argument signature is dropped rather than left beside the new one:
-- an overload PostgREST can still reach is an unverified path that stayed open.
-- ---------------------------------------------------------------------------------

drop function if exists public.accept_marketplace_terms(integer, text, text);

create or replace function public.accept_marketplace_terms(
  p_version   integer,
  p_wallet    text,
  p_signature text,
  p_user      uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet text := btrim(coalesce(p_wallet, ''));
begin
  -- No auth.uid() fallback on purpose: a null here means the caller reached this
  -- function without going through the verifier, and there is no safe guess to make.
  if p_user is null then
    raise exception 'a verified account is required' using errcode = '42501';
  end if;

  -- Shape checks are kept as defence in depth even though the route decodes both
  -- values to exact byte lengths before calling. They cost nothing and they are what
  -- stops a future second caller from being worse than this one.
  if not public.is_base58_address(v_wallet) then
    raise exception 'a payout wallet is required' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_signature, ''))) < 32 then
    raise exception 'a signature is required' using errcode = '22023';
  end if;

  update public.profiles set
    marketplace_terms_version = greatest(coalesce(p_version, 1), 1),
    marketplace_terms_wallet = v_wallet,
    marketplace_terms_signature = left(btrim(p_signature), 200),
    marketplace_terms_signed_at = now(),
    payout_wallet = v_wallet
  where id = p_user;

  return found;
end;
$$;

comment on function public.accept_marketplace_terms(integer, text, text, uuid) is
  'Files a VERIFIED seller-terms acceptance. Callable only by service_role, from /api/marketplace/terms, which checks the ed25519 signature against the claimed wallet over a message it rebuilt from the caller''s account id. Never grant this to authenticated: the signature is not checked here and cannot be.';

revoke all on function public.accept_marketplace_terms(integer, text, text, uuid) from public;
revoke all on function public.accept_marketplace_terms(integer, text, text, uuid) from anon;
revoke all on function public.accept_marketplace_terms(integer, text, text, uuid) from authenticated;
grant execute on function public.accept_marketplace_terms(integer, text, text, uuid) to service_role;

notify pgrst, 'reload schema';
