// MetaMask — watch-only tracking of an EVM wallet by its PUBLIC address. The
// "credential" is the 0x address (no secret), so a connection can only ever READ:
// native balance, ERC-20 holdings, and their USD value. There is deliberately no
// signing and no transfers — order/transfer entry on an EVM chain means holding
// the wallet's secp256k1 private key in browser-reachable JS, the exact
// key-downgrade this codebase refuses (see the Polymarket / Coinbase reasoning).
//
// Data comes from Blockscout's public v2 REST API — keyless and CORS `*`, so it
// is called straight from the browser (the Polymarket shape: no key, no Nitro
// proxy). One Blockscout instance per supported chain; the connect form's
// `chain` select picks which (stored in connection meta, default Ethereum).
//   - GET /api/v2/addresses/{hash}                → native coin balance (wei) +
//     the coin's USD rate (`exchange_rate`).
//   - GET /api/v2/addresses/{hash}/token-balances → every token the address
//     holds. Airdrop spam is rampant on EVM chains, so only PRICED ERC-20s
//     (Blockscout serves `exchange_rate` for tokens with a real market) become
//     positions — unpriced tokens are dropped rather than listed as worthless.

import type { AccountSummary, Candle, DataParams, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import {
  shortAddress,
  sortHoldings,
  walletAccountSummary,
  walletErr,
  walletPosition,
  type WalletHolding
} from './lib/wallet'
import { requestEvmAccount } from './lib/injectedWallets'
import type { MarketProvider, ProviderConnection, ValidateResult, WalletPairing } from './lib/types'

/** One supported EVM chain: its Blockscout instance + native coin symbol. */
export interface EvmChain {
  id: string
  label: string
  base: string
  coin: string
}

/** Chains the connect form offers, keyed by the `chain` meta value. */
export const METAMASK_CHAINS: Record<string, EvmChain> = {
  ethereum: { id: 'ethereum', label: 'Ethereum', base: 'https://eth.blockscout.com', coin: 'ETH' },
  base: { id: 'base', label: 'Base', base: 'https://base.blockscout.com', coin: 'ETH' },
  arbitrum: { id: 'arbitrum', label: 'Arbitrum One', base: 'https://arbitrum.blockscout.com', coin: 'ETH' },
  optimism: { id: 'optimism', label: 'OP Mainnet', base: 'https://optimism.blockscout.com', coin: 'ETH' },
  polygon: { id: 'polygon', label: 'Polygon', base: 'https://polygon.blockscout.com', coin: 'POL' }
}

/** Spam-dusted wallets can hold thousands of tokens; cap the positions list to
 *  the largest holdings by USD value (unpriced spam is already dropped). */
const MAX_TOKEN_POSITIONS = 50

const NOT_A_FEED =
  'MetaMask is a watch-only wallet — read it with ctx.data.account() / ctx.data.positions(), not history()/subscribe().'

/** EIP-155 chain id (as the wallet's hex eth_chainId) → our chain key, for the
 *  chains this connector supports. Pairing uses it to preselect the network the
 *  wallet is currently on; an unlisted chain falls back to Ethereum. */
export const EVM_CHAIN_IDS: Record<string, string> = {
  '0x1': 'ethereum',
  '0x2105': 'base',
  '0xa4b1': 'arbitrum',
  '0xa': 'optimism',
  '0x89': 'polygon'
}

/** Map a wallet-reported eth_chainId to a supported chain key (default ethereum). */
export function chainFromChainId(chainId: string | null | undefined): string {
  return EVM_CHAIN_IDS[(chainId || '').toLowerCase()] ?? 'ethereum'
}

/** Resolve the chain a connection targets from its stored meta. Empty/missing
 *  means Ethereum; an unknown value throws (silently reading the wrong chain
 *  would report wrong balances). */
export function metamaskChain(meta?: Record<string, string> | null): EvmChain {
  const id = (meta?.chain || '').trim()
  if (!id) return METAMASK_CHAINS.ethereum!
  const chain = METAMASK_CHAINS[id]
  if (!chain) {
    throw new Error(`Unknown MetaMask network "${id}" (supported: ${Object.keys(METAMASK_CHAINS).join(', ')})`)
  }
  return chain
}

/** Validate + normalize an EVM address (the only "credential" this connector
 *  takes — a public address for the watch-only view). */
export function normalizeEvmAddress(address: string): string {
  const a = (address || '').trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) {
    throw new Error('Enter a valid EVM wallet address (0x… 40 hex chars) to track it watch-only')
  }
  return a.toLowerCase()
}

/** Scale a raw integer token amount by its decimals. Precision above 2^53 is
 *  display-lossy, which is fine for a portfolio view. Null on bad input —
 *  including MISSING decimals (Number(null) is 0, which would massively
 *  over-count a raw wei-scale amount as whole units). */
export function unitsFromRaw(value: unknown, decimals: unknown): number | null {
  if (decimals == null || decimals === '') return null
  const dec = Number(decimals)
  if (!Number.isInteger(dec) || dec < 0 || dec > 77) return null
  const raw = Number(value)
  if (!Number.isFinite(raw) || raw < 0) return null
  return raw / 10 ** dec
}

/** One entry from `/token-balances`. Blockscout serves numbers as strings. */
export interface BlockscoutTokenBalance {
  value?: string
  token?: {
    symbol?: string | null
    decimals?: string | null
    exchange_rate?: string | null
    type?: string
    name?: string | null
  }
}

/** The `/addresses/{hash}` fields we read (numbers as strings). */
export interface BlockscoutAddress {
  coin_balance?: string | null
  exchange_rate?: string | null
}

/** Map one Blockscout token balance to a holding. Null (dropped) for anything
 *  that isn't a priced, non-zero ERC-20 with a symbol — the spam filter. */
export function mapBlockscoutToken(t: BlockscoutTokenBalance): WalletHolding | null {
  const token = t.token
  if (!token || token.type !== 'ERC-20') return null
  const symbol = (token.symbol || '').trim()
  if (!symbol) return null
  const price = numOr(token.exchange_rate, 0)
  if (price <= 0) return null
  const units = unitsFromRaw(t.value, token.decimals)
  if (!units || units <= 0) return null
  return { symbol, units, price, usd: units * price }
}

/** The native-coin holding from the address info, or null when empty. */
export function nativeHolding(info: BlockscoutAddress | null, chain: EvmChain): WalletHolding | null {
  const units = unitsFromRaw(info?.coin_balance ?? '0', 18)
  if (!units || units <= 0) return null
  const price = numOr(info?.exchange_rate, 0)
  return { symbol: chain.coin, units, price, usd: units * price, native: true }
}

// --- Network (browser-direct, keyless) --------------------------------------
// Not unit-tested (live HTTP); the pure mappers above are. Mirrors polymarket.

/** GET a Blockscout endpoint; a 404 means the address has never been seen on
 *  this chain — a valid, empty wallet — so it resolves null instead of throwing. */
async function blockscoutGet<T>(chain: EvmChain, path: string): Promise<T | null> {
  try {
    const data = await $fetch<T>(`${chain.base}/api/v2${path}`)
    return data as T
  } catch (err) {
    const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode
    if (status === 404) return null
    throw walletErr(err, `${chain.label} (Blockscout) request failed`)
  }
}

async function fetchHoldings(chain: EvmChain, address: string): Promise<WalletHolding[]> {
  const [info, tokens] = await Promise.all([
    blockscoutGet<BlockscoutAddress>(chain, `/addresses/${address}`),
    blockscoutGet<BlockscoutTokenBalance[]>(chain, `/addresses/${address}/token-balances`)
  ])
  const holdings: WalletHolding[] = []
  const native = nativeHolding(info, chain)
  if (native) holdings.push(native)
  for (const t of tokens ?? []) {
    const h = mapBlockscoutToken(t)
    if (h) holdings.push(h)
  }
  return sortHoldings(holdings, MAX_TOKEN_POSITIONS)
}

/** The address a read targets — the connection's stored address (apiKey slot),
 *  or the chosen account id. Throws with guidance when absent. */
function walletAddress(conn: ProviderConnection | null): string {
  const candidate = conn?.apiKey || conn?.meta?.accountId
  if (!candidate) {
    throw new Error('Add a wallet address to this MetaMask connection to read its balances and holdings')
  }
  return normalizeEvmAddress(candidate)
}

export const metamask: MarketProvider = {
  id: 'metamask',
  name: 'MetaMask',
  description:
    'Watch-only EVM wallet tracking by public address — native balance, ERC-20 holdings, and USD value via Blockscout public APIs (Ethereum, Base, Arbitrum, OP Mainnet, Polygon). No keys, no signing, no transfers.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }): Promise<ValidateResult> {
    const address = normalizeEvmAddress(apiKey)
    const chain = metamaskChain(meta)
    // Confirm the instance is reachable; 404 (never-seen address) is still valid.
    await blockscoutGet<BlockscoutAddress>(chain, `/addresses/${address}`)
    const accounts: ConnectionAccount[] = [{ id: address, label: shortAddress(address), currency: 'USD' }]
    return { accounts }
  },
  // Pair with the installed wallet: MetaMask's own popup approves sharing the
  // address, and the wallet's current network preselects the chain to read.
  async pairWallet(): Promise<WalletPairing> {
    const { address, chainId } = await requestEvmAccount()
    return { address: normalizeEvmAddress(address), meta: { chain: chainFromChainId(chainId) } }
  },
  // A wallet is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at account()/positions() instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  },
  async fetchAccount(conn: ProviderConnection | null): Promise<AccountSummary> {
    const address = walletAddress(conn)
    const holdings = await fetchHoldings(metamaskChain(conn?.meta), address)
    return walletAccountSummary('metamask', address, holdings)
  },
  async fetchPositions(conn: ProviderConnection | null): Promise<Position[]> {
    const address = walletAddress(conn)
    const holdings = await fetchHoldings(metamaskChain(conn?.meta), address)
    return holdings.map((h) => walletPosition('metamask', h))
  }
}
