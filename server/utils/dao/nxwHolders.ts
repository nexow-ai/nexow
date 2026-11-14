// NXW's biggest holders: the chain's largest token accounts, folded by the wallet that
// OWNS each one (a wallet can hold several accounts of the mint), with the Nexow
// member behind each wallet when one is linked.
//
// Read-only and best effort: an RPC or database failure gives fewer facts (no holders,
// or holders without faces), never an error — the minting panel must still load.

import type { DaoFace } from '../../../app/dao/types'
import { NXW_DECIMALS } from '../../../app/dao/nxw'
import type { DaoSettings } from './settings'
import type { Db } from './db'
import { rpcCall } from './chain'

export type NxwHolder = DaoFace & { wallet: string; amount: number }

export const NXW_HOLDERS_LIMIT = 10
const HOLDERS_TTL_MS = 60_000

interface LargestAccount { address: string; amount: string }
interface ParsedTokenAccount {
  data?: { parsed?: { type?: string; info?: { owner?: string; mint?: string } } }
}

/** Token accounts (with their owner) → holders by owner: summed, zero balances
 *  dropped, biggest first, at most `limit`. Amounts in whole NXW. Pure. */
export function aggregateHolders(accounts: { owner: string | null; units: bigint }[], limit = NXW_HOLDERS_LIMIT): { wallet: string; units: bigint }[] {
  const byOwner = new Map<string, bigint>()
  for (const a of accounts) {
    if (!a.owner || a.units <= 0n) continue
    byOwner.set(a.owner, (byOwner.get(a.owner) ?? 0n) + a.units)
  }
  return [...byOwner.entries()]
    .map(([wallet, units]) => ({ wallet, units }))
    .sort((a, b) => (b.units > a.units ? 1 : b.units < a.units ? -1 : a.wallet.localeCompare(b.wallet)))
    .slice(0, limit)
}

/** The linked member behind each wallet (dao_members with unlinked_at null → profile).
 *  null when the database couldn't be read. */
async function readFaces(getDb: () => Db, wallets: string[]): Promise<Map<string, DaoFace> | null> {
  const faces = new Map<string, DaoFace>()
  if (!wallets.length) return faces
  try {
    const db = getDb()
    const { data: members, error } = await db
      .from('dao_members')
      .select('wallet, user_id')
      .in('wallet', wallets)
      .is('unlinked_at', null)
    if (error) throw error
    const ids = [...new Set((members ?? []).map(m => m.user_id).filter((id): id is string => !!id))]
    const profiles = new Map<string, { username: string | null; avatar_url: string | null }>()
    if (ids.length) {
      const { data, error: profileError } = await db.from('profiles').select('id, username, avatar_url').in('id', ids)
      if (profileError) throw profileError
      for (const p of data ?? []) profiles.set(p.id, { username: p.username ?? null, avatar_url: p.avatar_url ?? null })
    }
    for (const m of members ?? []) {
      if (!m.user_id) continue
      const p = profiles.get(m.user_id)
      faces.set(m.wallet, { userId: m.user_id, username: p?.username ?? null, avatarUrl: p?.avatar_url ?? null })
    }
    return faces
  } catch (err) {
    console.warn('[dao] nxw holders: could not read members', err)
    return null
  }
}

/** Holders with the Nexow member behind each wallet, or nulls (also when the database
 *  can't be read: the holders still show, faceless). */
export async function attachMembers(db: Db, holders: { wallet: string; units: bigint }[]): Promise<NxwHolder[]> {
  return withFaces(holders, await readFaces(() => db, holders.map(h => h.wallet)))
}

function withFaces(holders: { wallet: string; units: bigint }[], faces: Map<string, DaoFace> | null): NxwHolder[] {
  return holders.map(h => ({
    wallet: h.wallet,
    amount: Number(h.units) / 10 ** NXW_DECIMALS,
    ...(faces?.get(h.wallet) ?? { userId: null, username: null, avatarUrl: null })
  }))
}

/** The largest token accounts of the mint, with each one's owner (one batched read). */
async function largestAccounts(settings: DaoSettings, mint: string): Promise<{ owner: string | null; units: bigint }[]> {
  const largest = await rpcCall<{ value: LargestAccount[] }>(settings.solana, 'getTokenLargestAccounts', [mint, { commitment: 'confirmed' }])
  const accounts = (largest.value ?? []).filter(a => a?.address && BigInt(a.amount || '0') > 0n)
  if (!accounts.length) return []
  const parsed = await rpcCall<{ value: (ParsedTokenAccount | null)[] }>(settings.solana, 'getMultipleAccounts', [
    accounts.map(a => a.address),
    { encoding: 'jsonParsed', commitment: 'confirmed' }
  ])
  return accounts.map((a, i) => {
    const info = parsed.value?.[i]?.data?.parsed?.info
    return { owner: info?.mint === mint && typeof info.owner === 'string' ? info.owner : null, units: BigInt(a.amount) }
  })
}

let cache: { mint: string; at: number; holders: NxwHolder[] } | null = null

/** The top holders of NXW (cached a minute per isolate); [] when the chain can't say.
 *  `getDb` is called only when there are holders to put faces to. */
export async function nxwHolders(settings: DaoSettings, getDb: () => Db): Promise<NxwHolder[]> {
  const mint = settings.nxwMint
  if (!mint) return []
  if (cache && cache.mint === mint && Date.now() - cache.at < HOLDERS_TTL_MS) return cache.holders
  let top: { wallet: string; units: bigint }[]
  try {
    top = aggregateHolders(await largestAccounts(settings, mint))
  } catch (err) {
    console.warn('[dao] nxw holders: could not read the chain', err)
    return []
  }
  const faces = await readFaces(getDb, top.map(h => h.wallet))
  const holders = withFaces(top, faces)
  // Only a complete answer is worth keeping; faceless holders retry on the next call.
  if (faces) cache = { mint, at: Date.now(), holders }
  return holders
}

/** A mint just landed: the next read lists holders afresh. */
export function forgetNxwHolders(): void {
  cache = null
}
