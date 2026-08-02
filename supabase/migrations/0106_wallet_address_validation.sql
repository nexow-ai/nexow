-- ---------------------------------------------------------------------------------
-- Payout addresses are validated as base58, not just measured.
--
-- publish_marketplace_asset only ever checked LENGTH (32-44), and the table check
-- added in 0081 was weaker still: `length(btrim(seller_wallet)) >= 32`, with no upper
-- bound and no alphabet. Two consequences:
--
--   * A typo'd or truncated address publishes cleanly and becomes the payout target
--     for every sale of that listing. USDC sent to a malformed address is not
--     recoverable, and the seller has no signal until a buyer pays and nothing lands.
--   * Price is mutable (0104), and repricing is a plain UPDATE on marketplace_assets
--     — it never passes through the RPC. So the RPC's stricter 32-44 bound could be
--     sidestepped entirely by setting a price and a wallet in one UPDATE.
--
-- The fix is a predicate both paths share, so the write path and the storage layer
-- cannot drift apart the way they had.
-- ---------------------------------------------------------------------------------

-- Base58 as Bitcoin/Solana define it: the ten digits minus 0, the alphabet minus the
-- four glyphs that collide when read aloud or in a sans-serif font (0/O, I/l). A
-- Solana address is a 32-byte ed25519 public key, which lands at 32-44 base58 chars.
--
-- This pattern is deliberately character-for-character the one the client already
-- enforced in `isSolanaAddress` (app/marketplace/usdc.ts) — the dialog was checking
-- properly all along and only the server was lax. Keep the two in step: if one moves,
-- move the other, or a listing the form accepts starts failing at the write.
create or replace function public.is_base58_address(p_address text)
returns boolean
language sql
immutable
parallel safe
as $$
  select p_address is not null
     and btrim(p_address) ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$';
$$;

comment on function public.is_base58_address(text) is
  'True when the text is a plausible base58 (Solana) address: 32-44 chars, no 0/O/I/l. Shape only — it does not prove the key is on the ed25519 curve or that anyone holds it.';

-- Existing rows are grandfathered (not valid): a listing published before this ran
-- may carry a wallet that fails the charset, and failing the migration over historical
-- data would be worse than leaving it. INSERT and UPDATE are checked either way, which
-- is what actually protects a payout — including the reprice path that skips the RPC.
alter table public.marketplace_assets drop constraint if exists marketplace_assets_paid_wallet_check;
alter table public.marketplace_assets
  add constraint marketplace_assets_paid_wallet_check
  check (price_usdc = 0 or public.is_base58_address(seller_wallet))
  not valid;

-- The profile-level default a seller fills in once, which the publish form reads from.
-- Catching it here means the bad address is rejected where it is TYPED rather than at
-- the first publish that inherits it.
alter table public.profiles drop constraint if exists profiles_payout_wallet_check;
alter table public.profiles
  add constraint profiles_payout_wallet_check
  check (payout_wallet is null or payout_wallet = '' or public.is_base58_address(payout_wallet))
  not valid;
