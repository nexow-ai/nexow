// The treasury's USDC over time, read from the chain: the latest transactions that
// touched the treasury's USDC account, each one's change to that account (its own
// pre/post token balances — robust to however the transfer was built), and a walk BACK
// from the balance now, so a history cut short still ends on the true number.
//
// Read-only and best effort: a failed chain read is an empty history, never a 500.

import type { DaoTreasuryHistory } from '../../../app/dao/types'
import type { DaoSettings } from './settings'
import { USDC_DECIMALS, daoKeys, treasuryAddresses } from './build'
import { getTokenBalance, recentSignatures, rpcCall } from './chain'

export const TREASURY_SIGNATURES_LIMIT = 100
export const TREASURY_FLOWS_LIMIT = 12
const BATCH = 8
const TTL_MS = 60_000

/** One change to the treasury's USDC account, in base units (signed: + in, − out). */
export interface TreasuryMovement {
  t: number
  signature: string
  units: bigint
}

interface TokenBalance { accountIndex: number; mint: string; uiTokenAmount?: { amount?: string } }
export interface TreasuryParsedTx {
  blockTime?: number | null
  meta?: { err: unknown; preTokenBalances?: TokenBalance[] | null; postTokenBalances?: TokenBalance[] | null } | null
  transaction?: { message?: { accountKeys?: ({ pubkey: string } | string)[] } }
}

/** How much `account` (a token account of `mint`) changed in `tx`, in base units; null
 *  when the transaction failed or doesn't name the account. Pure. */
export function tokenDelta(tx: TreasuryParsedTx, account: string, mint: string): bigint | null {
  if (!tx.meta || tx.meta.err) return null
  const keys = tx.transaction?.message?.accountKeys ?? []
  const index = keys.findIndex(k => (typeof k === 'string' ? k : k?.pubkey) === account)
  if (index < 0) return null
  const amount = (list: TokenBalance[] | null | undefined) => {
    const entry = (list ?? []).find(b => b.accountIndex === index && b.mint === mint)
    return BigInt(entry?.uiTokenAmount?.amount ?? '0')
  }
  return amount(tx.meta.postTokenBalances) - amount(tx.meta.preTokenBalances)
}

const whole = (units: bigint) => Number(units) / 10 ** USDC_DECIMALS

/**
 * Movements + the balance now → the history. `series` is the balance after each
 * movement, oldest first, opening with where it stood before the oldest movement read
 * and ending on the balance now; `flows` the latest movements, newest first. Movements
 * that changed nothing are left out. Pure.
 */
export function treasuryHistoryFrom(moves: TreasuryMovement[], balanceNowUnits: bigint, now = Date.now()): DaoTreasuryHistory {
  // Newest first; a stable sort keeps the chain's own order between equal times.
  const newest = moves.filter(m => m.units !== 0n).sort((a, b) => b.t - a.t)
  const series: DaoTreasuryHistory['series'] = []
  let after = balanceNowUnits
  for (const m of newest) {
    series.unshift({ t: m.t, usdc: whole(after) })
    after -= m.units
  }
  if (newest.length) series.unshift({ t: newest[newest.length - 1]!.t - 1, usdc: whole(after > 0n ? after : 0n) })
  series.push({ t: Math.max(now, series[series.length - 1]?.t ?? now), usdc: whole(balanceNowUnits) })
  return {
    series,
    flows: newest.slice(0, TREASURY_FLOWS_LIMIT).map(m => ({
      t: m.t,
      signature: m.signature,
      usdc: whole(m.units < 0n ? -m.units : m.units),
      direction: m.units > 0n ? 'in' as const : 'out' as const
    }))
  }
}

let cache: { account: string; at: number; value: DaoTreasuryHistory } | null = null

/** The treasury's USDC history (cached a minute per isolate). `ok: false` when the
 *  chain couldn't be read (the value is then empty, or missing a few movements). */
export async function treasuryHistory(settings: DaoSettings): Promise<{ value: DaoTreasuryHistory; ok: boolean }> {
  try {
    const keys = daoKeys(settings)
    const account = (await treasuryAddresses(keys)).treasuryUsdc.toBase58()
    if (cache && cache.account === account && Date.now() - cache.at < TTL_MS) return { value: cache.value, ok: true }
    const mint = keys.usdcMint.toBase58()
    const [sigs, balance] = await Promise.all([
      recentSignatures(settings.solana, account, TREASURY_SIGNATURES_LIMIT),
      getTokenBalance(settings.solana, account)
    ])
    const live = sigs.filter(s => !s.err)
    const moves: TreasuryMovement[] = []
    let complete = true
    for (let i = 0; i < live.length; i += BATCH) {
      const batch = live.slice(i, i + BATCH)
      const txs = await Promise.all(batch.map(s => rpcCall<TreasuryParsedTx | null>(settings.solana, 'getTransaction', [
        s.signature,
        { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }
      ]).catch(() => {
        complete = false
        return null
      })))
      txs.forEach((tx, j) => {
        const sig = batch[j]!
        if (!tx) return
        const units = tokenDelta(tx, account, mint)
        if (units == null || units === 0n) return
        moves.push({ t: (tx.blockTime ?? sig.blockTime ?? Math.floor(Date.now() / 1000)) * 1000, signature: sig.signature, units })
      })
    }
    const value = treasuryHistoryFrom(moves, balance)
    if (complete) cache = { account, at: Date.now(), value }
    return { value, ok: complete }
  } catch (err) {
    console.warn('[dao] treasury history: could not read the chain', err)
    return { value: { series: [], flows: [] }, ok: false }
  }
}

/** Money just moved: the next read walks the chain afresh. */
export function forgetTreasuryHistory(): void {
  cache = null
}
