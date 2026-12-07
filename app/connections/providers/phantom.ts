// Phantom — watch-only tracking of a Solana wallet by its PUBLIC address (a
// base58 pubkey, no secret). Like MetaMask, a connection can only ever READ:
// SOL balance, SPL token holdings, and their USD value. No signing and no
// transfers — that would mean an ed25519 private key in browser-reachable JS,
// the key-downgrade this codebase refuses.
//
// Solana's own public RPC (api.mainnet-beta.solana.com) 403s many networks and
// rate-limits hard, so balances come from Jupiter's lite API instead — keyless,
// CORS-open, and browser-direct (the Polymarket shape: no key, no Nitro proxy):
//   - GET /ultra/v1/balances/{address} → { 'SOL' | mint: { uiAmount, isFrozen } }
//   - GET /tokens/v2/search?query=m1,m2 → symbol / decimals / usdPrice per mint,
//     batched. Mints Jupiter doesn't know (spam, dead tokens) get no symbol or
//     price — they surface under a shortened mint with 0 value rather than
//     being silently dropped, since unlike Blockscout there is no price-based
//     spam signal to filter on. Frozen token accounts ARE dropped (freezing is
//     a common scam-token trait, and a frozen balance cannot be moved anyway).

import type { AccountSummary, Candle, DataParams, Position, SocialFeedParams, SocialPost } from '~/connections/contract'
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
import { requestPhantomAccount } from './lib/injectedWallets'
import type { MarketProvider, ProviderConnection, ValidateResult, WalletPairing } from './lib/types'

const JUP_BASE = 'https://lite-api.jup.ag'

/** Solana's public RPC — used ONLY for the best-effort activity feed. It
 *  rate-limits hard and 403s many networks (notably datacenter IPs, which is
 *  why the bots sweep can't use it), but usually answers browsers. */
const SOLANA_RPC = 'https://api.mainnet-beta.solana.com'

/** Wrapped SOL's mint — how Jupiter prices native SOL. */
export const WSOL_MINT = 'So11111111111111111111111111111111111111112'

/** Cap the positions list to the largest holdings (see MAX_TOKEN_POSITIONS in
 *  the metamask adapter — same reasoning, airdrop dust). */
const MAX_TOKEN_POSITIONS = 50

/** Batch size for the token-info lookup query string. */
const TOKEN_INFO_CHUNK = 50

/** Validate a Solana address: base58 alphabet (no 0 O I l), 32–44 chars. Unlike
 *  EVM addresses base58 is case-SENSITIVE, so it is never lowercased. */
export function normalizeSolanaAddress(address: string): string {
  const a = (address || '').trim()
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) {
    throw new Error('Enter a valid Solana wallet address (base58) to track it watch-only')
  }
  return a
}

/** A shortened mint stands in as the symbol for tokens Jupiter cannot name. */
export function mintSymbol(mint: string): string {
  return shortAddress(mint)
}

/** One balance entry from `/ultra/v1/balances/{address}`. */
export interface JupiterBalance {
  uiAmount?: number
  isFrozen?: boolean
}

/** One token from `/tokens/v2/search` — the fields we read. */
export interface JupiterTokenInfo {
  id?: string
  symbol?: string | null
  usdPrice?: number | null
}

/** Split a balances map into the SOL amount and the held (non-frozen, non-zero)
 *  SPL token mints. */
export function splitJupiterBalances(balances: Record<string, JupiterBalance>): {
  sol: number
  tokens: { mint: string; units: number }[]
} {
  let sol = 0
  const tokens: { mint: string; units: number }[] = []
  for (const [key, b] of Object.entries(balances ?? {})) {
    const units = numOr(b?.uiAmount, 0)
    if (units <= 0) continue
    if (key === 'SOL') sol = units
    else if (!b?.isFrozen) tokens.push({ mint: key, units })
  }
  return { sol, tokens }
}

/** Join balances with Jupiter's token info into normalized holdings. SOL prices
 *  via the wrapped-SOL mint; unknown mints keep 0 price under a short label. */
export function buildSolanaHoldings(
  sol: number,
  tokens: { mint: string; units: number }[],
  info: Map<string, JupiterTokenInfo>
): WalletHolding[] {
  const holdings: WalletHolding[] = []
  if (sol > 0) {
    const price = numOr(info.get(WSOL_MINT)?.usdPrice, 0)
    holdings.push({ symbol: 'SOL', units: sol, price, usd: sol * price, native: true })
  }
  for (const t of tokens) {
    const i = info.get(t.mint)
    const symbol = (i?.symbol || '').trim() || mintSymbol(t.mint)
    const price = numOr(i?.usdPrice, 0)
    holdings.push({ symbol, units: t.units, price, usd: t.units * price })
  }
  return sortHoldings(holdings, MAX_TOKEN_POSITIONS)
}

/** Chunk mints for the batched token-info query. */
export function chunkMints(mints: string[], size = TOKEN_INFO_CHUNK): string[][] {
  const chunks: string[][] = []
  for (let i = 0; i < mints.length; i += size) chunks.push(mints.slice(i, i + size))
  return chunks
}

/** One entry from getSignaturesForAddress. */
export interface SolanaSignature {
  signature?: string
  /** Unix seconds, or null for very old / unconfirmed entries. */
  blockTime?: number | null
  /** Non-null when the transaction failed. */
  err?: unknown
  memo?: string | null
}

/** Map one signature to a feed item. Without a per-tx lookup (one extra RPC
 *  call each — too heavy) there are no amounts, so the text is the memo when
 *  present, else a generic line; the explorer link carries the detail. */
export function mapSolanaSignature(sig: SolanaSignature, address: string, provider = 'phantom'): SocialPost | null {
  const signature = sig.signature
  if (!signature) return null
  const short = shortAddress(signature)
  let text = (sig.memo || '').trim() || `Transaction ${short}`
  if (sig.err != null) text = `[failed] ${text}`
  return {
    id: signature,
    provider,
    channel: address,
    text,
    createdAt: typeof sig.blockTime === 'number' && sig.blockTime > 0 ? sig.blockTime : 0,
    url: `https://solscan.io/tx/${signature}`
  }
}

// --- Network (browser-direct, keyless) --------------------------------------
// Not unit-tested (live HTTP); the pure mappers above are. Mirrors polymarket.

async function fetchBalances(address: string): Promise<Record<string, JupiterBalance>> {
  try {
    return await $fetch<Record<string, JupiterBalance>>(`${JUP_BASE}/ultra/v1/balances/${address}`)
  } catch (err) {
    throw walletErr(err, 'Solana balances request (Jupiter) failed')
  }
}

/** Resolve token info for held mints + wrapped SOL, tolerating lookup failures:
 *  pricing is an enrichment, so a failed chunk degrades to unpriced holdings
 *  instead of failing the whole account read. */
async function fetchTokenInfo(mints: string[]): Promise<Map<string, JupiterTokenInfo>> {
  const info = new Map<string, JupiterTokenInfo>()
  const chunks = chunkMints([WSOL_MINT, ...mints])
  const results = await Promise.allSettled(
    chunks.map((chunk) =>
      $fetch<JupiterTokenInfo[]>(`${JUP_BASE}/tokens/v2/search`, { query: { query: chunk.join(',') } })
    )
  )
  for (const r of results) {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue
    for (const t of r.value) {
      if (t?.id) info.set(t.id, t)
    }
  }
  return info
}

async function fetchHoldings(address: string): Promise<WalletHolding[]> {
  const { sol, tokens } = splitJupiterBalances(await fetchBalances(address))
  const info = await fetchTokenInfo(tokens.map((t) => t.mint))
  return buildSolanaHoldings(sol, tokens, info)
}

/** Keyless bot-watcher snapshot for a Solana address (see the EVM counterpart
 *  in ./lib/evmWallet). No transaction feed — Jupiter has none, and Solana's
 *  public RPC blocks datacenter IPs, so the bots sweep can't poll it. */
export async function fetchPhantomWalletSnapshot(address: string): Promise<{
  address: string
  nav: number
  balance: number
  positionCount: number
  txs: { id: string; text: string; time: number }[]
}> {
  const normalized = normalizeSolanaAddress(address)
  const holdings = await fetchHoldings(normalized)
  const native = holdings.find((h) => h.native)
  return {
    address: normalized,
    nav: holdings.reduce((s, h) => s + h.usd, 0),
    balance: native?.usd ?? 0,
    positionCount: holdings.length,
    txs: []
  }
}

/** The address a read targets — the connection's stored address (apiKey slot),
 *  or the chosen account id. Throws with guidance when absent. */
function walletAddress(conn: ProviderConnection | null, name: string): string {
  const candidate = conn?.apiKey || conn?.meta?.accountId
  if (!candidate) {
    throw new Error(`Add a wallet address to this ${name} connection to read its balances and holdings`)
  }
  return normalizeSolanaAddress(candidate)
}

/** The Solana half of a wallet venue, reusable by any wallet that tracks a Solana
 *  address (Phantom, Solflare, Backpack…). Reads are identical; only the identity
 *  and, for extension wallets, the pairing differ. */
export interface SolanaWalletAdapterOpts {
  id: string
  name: string
  description: string
  /** Ask the installed extension for its public key (no signing). Omit for
   *  paste-an-address venues. */
  pair?: () => Promise<{ address: string }>
}

/** A connected Solana address → holdings (shared with the multi-chain wallets). */
export async function fetchSolanaHoldings(address: string): Promise<WalletHolding[]> {
  return fetchHoldings(normalizeSolanaAddress(address))
}

export function makeSolanaWalletProvider(opts: SolanaWalletAdapterOpts): MarketProvider {
  const notAFeed = `${opts.name} is a watch-only wallet — read it with ctx.data.account() / ctx.data.positions(), not history()/subscribe().`
  return {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    requiresKey: true,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    async validate({ apiKey }): Promise<ValidateResult> {
      const address = normalizeSolanaAddress(apiKey)
      // Jupiter answers for any valid address (an empty map for unseen wallets)
      // and 400s malformed ones, so this doubles as an on-chain shape check.
      await fetchBalances(address)
      const accounts: ConnectionAccount[] = [{ id: address, label: shortAddress(address), currency: 'USD' }]
      return { accounts }
    },
    // Pair with the installed wallet: its own popup approves sharing the public
    // key — nothing is typed in and nothing is ever signed.
    ...(opts.pair
      ? {
          pairWallet: async (): Promise<WalletPairing> => {
            const { address } = await opts.pair!()
            return { address: normalizeSolanaAddress(address) }
          }
        }
      : {}),
    // A wallet is not a candle source; the two market methods exist only to satisfy
    // the provider interface and point the caller at account()/positions() instead.
    fetchHistory: (_params: DataParams): Promise<Candle[]> => {
      throw new Error(notAFeed)
    },
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(notAFeed)
      return () => {}
    },
    // BEST-EFFORT activity feed via Solana's public RPC (browser-side only in
    // practice — see SOLANA_RPC). Degrades to an EMPTY list instead of throwing:
    // the RPC blocking a network is an availability condition, not a user error,
    // and a wallet widget should keep rendering its balances regardless.
    async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
      const address = walletAddress(conn, opts.name)
      const limit = Math.min(Math.max(params.limit ?? 25, 1), 50)
      try {
        const res = await $fetch<{ result?: SolanaSignature[] }>(SOLANA_RPC, {
          method: 'POST',
          body: { jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [address, { limit }] }
        })
        return (res?.result ?? [])
          .map((s) => mapSolanaSignature(s, address, opts.id))
          .filter((p): p is SocialPost => p !== null)
      } catch {
        return []
      }
    },
    async fetchAccount(conn: ProviderConnection | null): Promise<AccountSummary> {
      const address = walletAddress(conn, opts.name)
      return walletAccountSummary(opts.id, address, await fetchHoldings(address))
    },
    async fetchPositions(conn: ProviderConnection | null): Promise<Position[]> {
      const address = walletAddress(conn, opts.name)
      return (await fetchHoldings(address)).map((h) => walletPosition(opts.id, h))
    }
  }
}

export const phantom: MarketProvider = makeSolanaWalletProvider({
  id: 'phantom',
  name: 'Phantom',
  description:
    'Watch-only Solana wallet tracking by public address — SOL balance, SPL token holdings, and USD value via Jupiter public APIs. No keys, no signing, no transfers.',
  pair: requestPhantomAccount
})
