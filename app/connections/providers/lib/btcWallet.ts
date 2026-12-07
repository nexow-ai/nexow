// Bitcoin watch-only wallet machinery: one PUBLIC mainnet address (bech32
// `bc1…`, or legacy `1…` / `3…`) read keyless from mempool.space's public
// Esplora API — CORS `*`, browser-direct, the same transport shape as the EVM
// (Blockscout) and Solana (Jupiter) wallets:
//   - GET /api/address/{addr}     → chain_stats + mempool_stats, each with
//     funded_txo_sum / spent_txo_sum in satoshis. Balance = funded − spent,
//     confirmed plus unconfirmed (what a wallet app shows).
//   - GET /api/v1/prices          → { USD, EUR, … } spot price of 1 BTC.
//   - GET /api/address/{addr}/txs → the newest transactions (mempool first),
//     surfaced to widgets as ctx.data.feed() items.
// mempool.space answers 400 "Invalid Bitcoin address" for anything malformed
// (including a bad checksum), so validate() doubles as the checksum check.
//
// Only an address is watched: an xpub would reveal every address of a wallet
// at once, which is more than "one public address" and is deliberately not
// accepted.

import type { AccountSummary, Candle, DataParams, Position, SocialFeedParams, SocialPost } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { shortAddress, walletAccountSummary, walletErr, walletPosition, type WalletHolding } from './wallet'
import type { MarketProvider, ProviderConnection, ValidateResult } from './types'

export const MEMPOOL_BASE = 'https://mempool.space'

const SATS_PER_BTC = 100_000_000
const DEFAULT_FEED_LIMIT = 25
const MAX_FEED_LIMIT = 50

/** Mainnet only: bech32/bech32m (`bc1…`, one case) or base58 P2PKH/P2SH (`1…`/`3…`,
 *  at most 34 chars — a 25-byte payload). Testnet prefixes (tb1, m, n, 2) and
 *  extended keys (xpub…) are refused. Bech32 is case-insensitive but never mixed,
 *  so an all-uppercase address is lowercased; base58 is case-sensitive. */
export function isBitcoinAddress(address: string): boolean {
  const a = (address || '').trim()
  if (/^(bc1[02-9ac-hj-np-z]{8,87}|BC1[02-9AC-HJ-NP-Z]{8,87})$/.test(a)) return true
  return /^[13][1-9A-HJ-NP-Za-km-z]{25,33}$/.test(a)
}

export function normalizeBitcoinAddress(address: string): string {
  const a = (address || '').trim()
  if (!isBitcoinAddress(a)) {
    throw new Error('Enter a valid Bitcoin mainnet address (bc1…, 1… or 3…) to track it watch-only')
  }
  return a.startsWith('BC1') ? a.toLowerCase() : a
}

/** The two halves of an Esplora address response we read. */
export interface EsploraStats {
  funded_txo_sum?: number
  spent_txo_sum?: number
}
export interface EsploraAddress {
  chain_stats?: EsploraStats
  mempool_stats?: EsploraStats
}

/** Confirmed + unconfirmed balance in satoshis (never negative). */
export function satsBalance(info: EsploraAddress | null): number {
  const part = (s?: EsploraStats) => numOr(s?.funded_txo_sum, 0) - numOr(s?.spent_txo_sum, 0)
  return Math.max(0, part(info?.chain_stats) + part(info?.mempool_stats))
}

/** A balance + spot price → the wallet's single holding (empty when it holds nothing). */
export function bitcoinHoldings(sats: number, usdPrice: number): WalletHolding[] {
  if (sats <= 0) return []
  const units = sats / SATS_PER_BTC
  const price = Number.isFinite(usdPrice) && usdPrice > 0 ? usdPrice : 0
  return [{ symbol: 'BTC', units, price, usd: units * price, native: true }]
}

/** One Esplora transaction — the fields the feed reads. */
export interface EsploraTx {
  txid?: string
  vin?: { prevout?: { scriptpubkey_address?: string; value?: number } | null }[]
  vout?: { scriptpubkey_address?: string; value?: number }[]
  status?: { confirmed?: boolean; block_time?: number }
}

function btcAmount(sats: number): string {
  return `${(sats / SATS_PER_BTC).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')} BTC`
}

/** An Esplora tx → a feed item, from the address's point of view: its net
 *  change (outputs paying it minus the inputs it spent). Unconfirmed txs are
 *  marked and dated now (they have no block time yet). Null without a txid. */
export function mapEsploraTx(tx: EsploraTx, address: string, provider: string, nowSec = Math.floor(Date.now() / 1000)): SocialPost | null {
  if (!tx.txid) return null
  const received = (tx.vout ?? []).filter((o) => o.scriptpubkey_address === address).reduce((s, o) => s + numOr(o.value, 0), 0)
  const spent = (tx.vin ?? []).filter((i) => i.prevout?.scriptpubkey_address === address).reduce((s, i) => s + numOr(i.prevout?.value, 0), 0)
  const net = received - spent
  let text = net > 0 ? `Received ${btcAmount(net)}` : net < 0 ? `Sent ${btcAmount(-net)}` : 'Self-transfer'
  const confirmed = tx.status?.confirmed === true
  if (!confirmed) text = `[unconfirmed] ${text}`
  return {
    id: tx.txid,
    provider,
    author: shortAddress(address),
    channel: address,
    text,
    createdAt: confirmed ? numOr(tx.status?.block_time, 0) : nowSec,
    url: `${MEMPOOL_BASE}/tx/${tx.txid}`
  }
}

// --- Network (browser-direct, keyless) --------------------------------------

async function mempoolGet<T>(path: string): Promise<T> {
  try {
    return (await $fetch<T>(`${MEMPOOL_BASE}${path}`)) as T
  } catch (err) {
    throw walletErr(err, 'Bitcoin (mempool.space) request failed')
  }
}

/** BTC spot in USD; a failed price read degrades to 0 (balance still shows). */
async function fetchBtcUsd(): Promise<number> {
  try {
    const prices = await mempoolGet<{ USD?: number }>('/api/v1/prices')
    return numOr(prices?.USD, 0)
  } catch {
    return 0
  }
}

export async function fetchBitcoinHoldings(address: string): Promise<WalletHolding[]> {
  const a = normalizeBitcoinAddress(address)
  const [info, usd] = await Promise.all([mempoolGet<EsploraAddress>(`/api/address/${a}`), fetchBtcUsd()])
  return bitcoinHoldings(satsBalance(info), usd)
}

export async function fetchBitcoinActivity(address: string, provider: string, limit: number): Promise<SocialPost[]> {
  const a = normalizeBitcoinAddress(address)
  const txs = await mempoolGet<EsploraTx[]>(`/api/address/${a}/txs`)
  return (Array.isArray(txs) ? txs : [])
    .map((t) => mapEsploraTx(t, a, provider))
    .filter((p): p is SocialPost => p !== null)
    .slice(0, limit)
}

export interface BitcoinWalletAdapterOpts {
  id: string
  name: string
  description: string
}

function storedAddress(conn: ProviderConnection | null, name: string): string {
  const candidate = conn?.apiKey || conn?.meta?.accountId
  if (!candidate) {
    throw new Error(`Add a wallet address to this ${name} connection to read its balances and holdings`)
  }
  return normalizeBitcoinAddress(candidate)
}

/** A watch-only Bitcoin wallet venue (paste-an-address; no extension pairing). */
export function makeBitcoinWalletProvider(opts: BitcoinWalletAdapterOpts): MarketProvider {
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
    async validate({ apiKey }): Promise<ValidateResult> {
      const address = normalizeBitcoinAddress(apiKey)
      // 200 for any valid address (zeros if never used), 400 for a bad checksum.
      await mempoolGet<EsploraAddress>(`/api/address/${address}`)
      const accounts: ConnectionAccount[] = [{ id: address, label: shortAddress(address), currency: 'USD' }]
      return { accounts }
    },
    fetchHistory: (_params: DataParams): Promise<Candle[]> => {
      throw new Error(notAFeed)
    },
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(notAFeed)
      return () => {}
    },
    async fetchAccount(conn: ProviderConnection | null): Promise<AccountSummary> {
      const address = storedAddress(conn, opts.name)
      return walletAccountSummary(opts.id, address, await fetchBitcoinHoldings(address))
    },
    async fetchPositions(conn: ProviderConnection | null): Promise<Position[]> {
      const address = storedAddress(conn, opts.name)
      return (await fetchBitcoinHoldings(address)).map((h) => walletPosition(opts.id, h))
    },
    async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
      const address = storedAddress(conn, opts.name)
      const limit = Math.min(Math.max(params.limit ?? DEFAULT_FEED_LIMIT, 1), MAX_FEED_LIMIT)
      return fetchBitcoinActivity(address, opts.id, limit)
    }
  }
}
