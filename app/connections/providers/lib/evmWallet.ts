// Shared EVM watch-only wallet machinery: everything that is identical across
// MetaMask, Coinbase Wallet, and Trust Wallet. The wallets differ ONLY in how
// they are detected/paired in the browser (see ./injectedWallets) — once an
// address is stored, balances, holdings, and activity for all of them are read
// the same way, from the SAME public Blockscout instances, keyless and
// browser-direct (CORS `*`, the polymarket shape: no key, no Nitro proxy).
//   - GET /api/v2/addresses/{hash}                → native coin balance (wei) +
//     the coin's USD rate (`exchange_rate`).
//   - GET /api/v2/addresses/{hash}/token-balances → every token the address
//     holds. Airdrop spam is rampant, so only PRICED ERC-20s (Blockscout serves
//     `exchange_rate` for tokens with a real market) become positions.
//   - GET /api/v2/addresses/{hash}/transactions   → recent activity, surfaced
//     to widgets as ctx.data.feed() items.
// `makeEvmWalletProvider` assembles a full MarketProvider from this plus the
// wallet's own pairing function.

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
} from './wallet'
import type { MarketProvider, ProviderConnection, ValidateResult, WalletPairing } from './types'

/** One supported EVM chain: its Blockscout instance + native coin symbol. */
export interface EvmChain {
  id: string
  label: string
  base: string
  coin: string
}

/** Chains the connect form offers, keyed by the `chain` meta value. (Scroll is
 *  absent on purpose: scroll.blockscout.com now redirects to scrollscan.com,
 *  an Etherscan-family API this reader does not speak.) */
export const EVM_CHAINS: Record<string, EvmChain> = {
  ethereum: { id: 'ethereum', label: 'Ethereum', base: 'https://eth.blockscout.com', coin: 'ETH' },
  base: { id: 'base', label: 'Base', base: 'https://base.blockscout.com', coin: 'ETH' },
  arbitrum: { id: 'arbitrum', label: 'Arbitrum One', base: 'https://arbitrum.blockscout.com', coin: 'ETH' },
  optimism: { id: 'optimism', label: 'OP Mainnet', base: 'https://optimism.blockscout.com', coin: 'ETH' },
  polygon: { id: 'polygon', label: 'Polygon', base: 'https://polygon.blockscout.com', coin: 'POL' },
  gnosis: { id: 'gnosis', label: 'Gnosis', base: 'https://gnosis.blockscout.com', coin: 'xDAI' },
  zksync: { id: 'zksync', label: 'zkSync Era', base: 'https://zksync.blockscout.com', coin: 'ETH' }
}

/** EIP-155 chain id (as the wallet's hex eth_chainId) → our chain key, for the
 *  chains this connector supports. Pairing uses it to preselect the network the
 *  wallet is currently on; an unlisted chain falls back to Ethereum. */
export const EVM_CHAIN_IDS: Record<string, string> = {
  '0x1': 'ethereum',
  '0x2105': 'base',
  '0xa4b1': 'arbitrum',
  '0xa': 'optimism',
  '0x89': 'polygon',
  '0x64': 'gnosis',
  '0x144': 'zksync'
}

/** Map a wallet-reported eth_chainId to a supported chain key (default ethereum). */
export function chainFromChainId(chainId: string | null | undefined): string {
  return EVM_CHAIN_IDS[(chainId || '').toLowerCase()] ?? 'ethereum'
}

/** The special chain value meaning "aggregate every supported network". */
export const EVM_ALL_CHAINS_KEY = 'all'

/** Resolve the chain a connection targets from its stored meta. Empty/missing
 *  means Ethereum; an unknown value throws (silently reading the wrong chain
 *  would report wrong balances). Does NOT accept 'all' — aggregate callers use
 *  resolveEvmChains. */
export function evmChain(meta?: Record<string, string> | null): EvmChain {
  const id = (meta?.chain || '').trim()
  if (!id) return EVM_CHAINS.ethereum!
  const chain = EVM_CHAINS[id]
  if (!chain) {
    throw new Error(`Unknown EVM network "${id}" (supported: ${EVM_ALL_CHAINS_KEY}, ${Object.keys(EVM_CHAINS).join(', ')})`)
  }
  return chain
}

/** The chain set a read fans out over: one chain, or every supported one when
 *  the connection picked "All networks". */
export function resolveEvmChains(meta?: Record<string, string> | null): EvmChain[] {
  if ((meta?.chain || '').trim() === EVM_ALL_CHAINS_KEY) return Object.values(EVM_CHAINS)
  return [evmChain(meta)]
}

/** Validate + normalize an EVM address (the only "credential" a wallet
 *  connector takes — a public address for the watch-only view). */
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

/** Spam-dusted wallets can hold thousands of tokens; cap the positions list to
 *  the largest holdings by USD value (unpriced spam is already dropped). */
const MAX_TOKEN_POSITIONS = 50

/** NFT collections have NO price/spam signal at all (unlike ERC-20s, whose
 *  missing exchange_rate marks spam), so they are appended AFTER the priced
 *  holdings under a hard cap instead of competing with them. */
const MAX_NFT_POSITIONS = 10

/** Feed page bounds for the activity surface. */
const DEFAULT_FEED_LIMIT = 25
const MAX_FEED_LIMIT = 50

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

/** One entry from `/addresses/{hash}/transactions` — the fields we read. */
export interface BlockscoutTx {
  hash?: string
  /** ISO timestamp. */
  timestamp?: string | null
  from?: { hash?: string } | null
  to?: { hash?: string } | null
  /** Native value in wei (string). */
  value?: string | null
  /** Decoded called-function name for contract calls, when Blockscout knows it. */
  method?: string | null
  /** 'ok' | 'error'. */
  status?: string | null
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

/** One entry from `/addresses/{hash}/nft/collections` — the fields we read. */
export interface BlockscoutNftCollection {
  amount?: string
  token?: {
    symbol?: string | null
    name?: string | null
    type?: string
  }
}

/** Map one NFT collection to a zero-value holding (`NFT:<symbol>` × count), or
 *  null when it isn't a countable ERC-721/1155 collection with a name. */
export function mapNftCollection(c: BlockscoutNftCollection): WalletHolding | null {
  const token = c.token
  if (!token || (token.type !== 'ERC-721' && token.type !== 'ERC-1155')) return null
  const label = (token.symbol || token.name || '').trim()
  if (!label) return null
  const units = Number(c.amount)
  if (!Number.isFinite(units) || units <= 0) return null
  return { symbol: `NFT:${label}`, units, price: 0, usd: 0 }
}

/** Merge per-chain holding lists into one portfolio: same-symbol rows sum their
 *  units and USD value (ETH held on three chains is one ETH row), the native
 *  flag survives the merge, and the price is re-derived from the merged totals. */
export function mergeEvmHoldings(lists: WalletHolding[][]): WalletHolding[] {
  const bySymbol = new Map<string, WalletHolding>()
  for (const list of lists) {
    for (const h of list) {
      const prev = bySymbol.get(h.symbol)
      if (!prev) {
        bySymbol.set(h.symbol, { ...h })
        continue
      }
      prev.units += h.units
      prev.usd += h.usd
      prev.price = prev.units > 0 && prev.usd > 0 ? prev.usd / prev.units : Math.max(prev.price, h.price)
      if (h.native) prev.native = true
    }
  }
  return [...bySymbol.values()]
}

/** Map one transaction to a normalized feed item: "Sent 0.5 ETH to 0x12…cd",
 *  "Received … from …", or "Called swap on 0x…" for valueless contract calls.
 *  Failed transactions are prefixed. Null when the entry has no hash. */
export function mapBlockscoutTx(tx: BlockscoutTx, address: string, chain: EvmChain, provider: string): SocialPost | null {
  const hash = tx.hash
  if (!hash) return null
  const me = address.toLowerCase()
  const from = (tx.from?.hash || '').toLowerCase()
  const to = (tx.to?.hash || '').toLowerCase()
  const sent = from === me
  const counterparty = sent ? to : from
  const who = counterparty ? shortAddress(counterparty) : 'contract creation'
  const units = unitsFromRaw(tx.value ?? '0', 18) ?? 0
  const amount = units > 0 ? `${trimAmount(units)} ${chain.coin}` : ''
  let text: string
  if (amount) {
    text = sent ? `Sent ${amount} to ${who}` : `Received ${amount} from ${who}`
  } else if (tx.method) {
    text = `Called ${tx.method} on ${who}`
  } else {
    text = sent ? `Transaction to ${who}` : `Transaction from ${who}`
  }
  if (tx.status === 'error') text = `[failed] ${text}`
  const createdAtMs = tx.timestamp ? Date.parse(tx.timestamp) : NaN
  return {
    id: hash,
    provider,
    author: who,
    channel: address,
    text,
    createdAt: Number.isFinite(createdAtMs) ? Math.floor(createdAtMs / 1000) : 0,
    url: `${chain.base}/tx/${hash}`
  }
}

/** 1234.5678… → '1234.57'; tiny balances keep enough places to be non-zero. */
function trimAmount(units: number): string {
  if (units >= 1) return units.toFixed(2).replace(/\.00$/, '')
  return units.toPrecision(3).replace(/\.?0+$/, '')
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

/** One chain's raw holdings: priced tokens (incl. native) + NFT collections. */
async function fetchChainHoldings(chain: EvmChain, address: string): Promise<{ tokens: WalletHolding[]; nfts: WalletHolding[] }> {
  const [info, tokens, nftCollections] = await Promise.all([
    blockscoutGet<BlockscoutAddress>(chain, `/addresses/${address}`),
    blockscoutGet<BlockscoutTokenBalance[]>(chain, `/addresses/${address}/token-balances`),
    blockscoutGet<{ items?: BlockscoutNftCollection[] }>(chain, `/addresses/${address}/nft/collections?type=ERC-721%2CERC-1155`)
  ])
  const out: WalletHolding[] = []
  const native = nativeHolding(info, chain)
  if (native) out.push(native)
  for (const t of tokens ?? []) {
    const h = mapBlockscoutToken(t)
    if (h) out.push(h)
  }
  const nfts: WalletHolding[] = []
  for (const c of nftCollections?.items ?? []) {
    const h = mapNftCollection(c)
    if (h) nfts.push(h)
  }
  return { tokens: out, nfts }
}

/** Settle a per-chain fan-out, tolerating individual instance outages: partial
 *  data beats none for a dashboard, but if EVERY chain failed the error is real
 *  and is re-thrown (first failure). */
function settleChains<T>(results: PromiseSettledResult<T>[]): T[] {
  const ok = results.filter((r): r is PromiseFulfilledResult<T> => r.status === 'fulfilled').map((r) => r.value)
  if (!ok.length) {
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    throw failed?.reason instanceof Error ? failed.reason : new Error('wallet read failed')
  }
  return ok
}

/** The portfolio a connection's meta addresses: one chain, or the merged
 *  aggregate of every supported chain for "All networks" — priced holdings
 *  (largest first) with NFT collections appended under their own cap. */
async function fetchEvmHoldings(meta: Record<string, string> | undefined, address: string): Promise<WalletHolding[]> {
  const chains = resolveEvmChains(meta)
  const perChain = settleChains(await Promise.allSettled(chains.map((c) => fetchChainHoldings(c, address))))
  const tokens = sortHoldings(mergeEvmHoldings(perChain.map((r) => r.tokens)), MAX_TOKEN_POSITIONS)
  const nfts = sortHoldings(mergeEvmHoldings(perChain.map((r) => r.nfts)), MAX_NFT_POSITIONS)
  return [...tokens, ...nfts]
}

async function fetchChainActivity(chain: EvmChain, address: string, provider: string, limit: number): Promise<SocialPost[]> {
  const res = await blockscoutGet<{ items?: BlockscoutTx[] } | BlockscoutTx[]>(chain, `/addresses/${address}/transactions`)
  const items = Array.isArray(res) ? res : res?.items ?? []
  const posts: SocialPost[] = []
  for (const tx of items) {
    const post = mapBlockscoutTx(tx, address, chain, provider)
    if (post) posts.push(post)
    if (posts.length >= limit) break
  }
  return posts
}

/** Recent activity across the connection's chain (or all of them), newest first. */
async function fetchEvmActivity(meta: Record<string, string> | undefined, address: string, provider: string, limit: number): Promise<SocialPost[]> {
  const chains = resolveEvmChains(meta)
  const perChain = settleChains(await Promise.allSettled(chains.map((c) => fetchChainActivity(c, address, provider, limit))))
  return perChain.flat().sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
}

/** A keyless snapshot of one address, for the bots runtime (wallet watchers).
 *  Structurally matches WalletSnapshot in ~/bots/contract — defined here so the
 *  connections layer doesn't import the bots contract. */
export interface EvmWalletSnapshotResult {
  address: string
  nav: number
  balance: number
  positionCount: number
  txs: { id: string; text: string; time: number }[]
}

/** How many recent txs a bot snapshot carries (diffed server-side per sweep). */
const SNAPSHOT_TX_LIMIT = 25

/** Fetch the bot-watcher snapshot for an EVM address: holdings (nav + native
 *  sleeve) plus recent transactions, all keyless via Blockscout. Runs both in
 *  the browser and in Nitro (the bots cron sweep). `chainKey` may be 'all'. */
export async function fetchEvmWalletSnapshot(
  chainKey: string | undefined,
  address: string,
  providerId: string
): Promise<EvmWalletSnapshotResult> {
  const meta = chainKey ? { chain: chainKey } : undefined
  const normalized = normalizeEvmAddress(address)
  const [holdings, activity] = await Promise.all([
    fetchEvmHoldings(meta, normalized),
    fetchEvmActivity(meta, normalized, providerId, SNAPSHOT_TX_LIMIT)
  ])
  // The native sleeve may be several rows after an all-chains merge (ETH + POL
  // + xDAI) — the balance is their sum.
  const nativeUsd = holdings.filter((h) => h.native).reduce((s, h) => s + h.usd, 0)
  return {
    address: normalized,
    nav: holdings.reduce((s, h) => s + h.usd, 0),
    balance: nativeUsd,
    positionCount: holdings.length,
    txs: activity.map((p) => ({ id: p.id, text: p.text, time: p.createdAt }))
  }
}

/** What a concrete EVM wallet venue supplies on top of the shared machinery. */
export interface EvmWalletAdapterOpts {
  id: string
  name: string
  description: string
  /** Ask the INSTALLED wallet for its address + current chain (its own popup).
   *  Omit for wallets with no injected provider (Ledger — hardware): the venue
   *  then has no "Connect" button and is paste-an-address only. */
  pair?: () => Promise<{ address: string; chainId: string | null }>
}

/** The address a read targets — the connection's stored address (apiKey slot),
 *  or the chosen account id. Throws with guidance when absent. */
function storedAddress(conn: ProviderConnection | null, name: string): string {
  const candidate = conn?.apiKey || conn?.meta?.accountId
  if (!candidate) {
    throw new Error(`Add a wallet address to this ${name} connection to read its balances and holdings`)
  }
  return normalizeEvmAddress(candidate)
}

/** Assemble a watch-only EVM wallet MarketProvider (MetaMask / Coinbase Wallet /
 *  Trust Wallet differ only in detection + branding). */
export function makeEvmWalletProvider(opts: EvmWalletAdapterOpts): MarketProvider {
  const notAFeed =
    `${opts.name} is a watch-only wallet — read it with ctx.data.account() / ctx.data.positions() ` +
    `(activity via ctx.data.feed()), not history()/subscribe().`
  return {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    requiresKey: true,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    async validate({ apiKey, meta }): Promise<ValidateResult> {
      const address = normalizeEvmAddress(apiKey)
      // 'All networks' pings Ethereum as the representative instance; a single
      // chain pings itself. 404 (never-seen address) is still valid.
      const chain = resolveEvmChains(meta)[0]!
      await blockscoutGet<BlockscoutAddress>(chain, `/addresses/${address}`)
      const accounts: ConnectionAccount[] = [{ id: address, label: shortAddress(address), currency: 'USD' }]
      return { accounts }
    },
    // Pair with the installed wallet: its own popup approves sharing the
    // address, and the wallet's current network preselects the chain to read.
    // Absent for wallets with no injected provider (Ledger).
    ...(opts.pair
      ? {
          pairWallet: async (): Promise<WalletPairing> => {
            const { address, chainId } = await opts.pair!()
            return { address: normalizeEvmAddress(address), meta: { chain: chainFromChainId(chainId) } }
          }
        }
      : {}),
    // A wallet is not a candle source; the two market methods exist only to
    // satisfy the provider interface and point at the account/feed surfaces.
    fetchHistory: (_params: DataParams): Promise<Candle[]> => {
      throw new Error(notAFeed)
    },
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(notAFeed)
      return () => {}
    },
    async fetchAccount(conn: ProviderConnection | null): Promise<AccountSummary> {
      const address = storedAddress(conn, opts.name)
      const holdings = await fetchEvmHoldings(conn?.meta, address)
      return walletAccountSummary(opts.id, address, holdings)
    },
    async fetchPositions(conn: ProviderConnection | null): Promise<Position[]> {
      const address = storedAddress(conn, opts.name)
      const holdings = await fetchEvmHoldings(conn?.meta, address)
      return holdings.map((h) => walletPosition(opts.id, h))
    },
    // Recent on-chain activity as a normalized feed (ctx.data.feed()). The
    // `channel`/`query` params don't apply to a wallet and are ignored.
    async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
      const address = storedAddress(conn, opts.name)
      const limit = Math.min(Math.max(params.limit ?? DEFAULT_FEED_LIMIT, 1), MAX_FEED_LIMIT)
      return fetchEvmActivity(conn?.meta, address, opts.id, limit)
    }
  }
}
