// Solana reads and writes for the DAO, over plain JSON-RPC (server/utils/solana.ts).
//
// No web3.js `Connection`: the server only ever needs a handful of methods, and a
// Connection drags in websockets and retry machinery that has no place in a Worker.
// Accounts come back base64 and are decoded with the SDK's borsh parsers.

import { PublicKey, type Transaction } from '@solana/web3.js'
import { solanaRpc, type SolanaSettings } from '../solana'
import { GovernanceAccountParser } from './sdk'

export interface RawAccount {
  pubkey: string
  lamports: number
  owner: string
  data: Buffer
  executable: boolean
}

interface RpcAccountValue {
  lamports: number
  owner: string
  data: [string, string]
  executable: boolean
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** One RPC call with backoff on rate limits (public endpoints 429 freely). RPC-level
 *  errors throw with the provider's message, so callers see why. */
export async function rpcCall<T>(settings: SolanaSettings, method: string, params: unknown[], attempts = 4): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const { result, error } = await solanaRpc<T>(settings, method, params)
      if (error) {
        if (error.code === 429 || /rate|too many/i.test(error.message)) {
          lastError = new Error(error.message)
          await sleep(400 * 2 ** attempt)
          continue
        }
        const err = new Error(`${method}: ${error.message}`) as Error & { rpcCode?: number; rpcData?: unknown }
        err.rpcCode = error.code
        err.rpcData = (error as { data?: unknown }).data
        throw err
      }
      return result as T
    } catch (err) {
      const message = String((err as Error)?.message ?? err)
      if (/Solana RPC 429|fetch failed|ECONNRESET|503/.test(message) && attempt < attempts - 1) {
        lastError = err
        await sleep(400 * 2 ** attempt)
        continue
      }
      throw err
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${method} failed`)
}

/** getMultipleAccounts in chunks of 100 (the RPC cap); `null` for accounts that do not
 *  exist. Order matches the input. */
export async function getAccounts(settings: SolanaSettings, pubkeys: string[]): Promise<(RawAccount | null)[]> {
  const out: (RawAccount | null)[] = []
  for (let i = 0; i < pubkeys.length; i += 100) {
    const chunk = pubkeys.slice(i, i + 100)
    const res = await rpcCall<{ value: (RpcAccountValue | null)[] }>(settings, 'getMultipleAccounts', [
      chunk,
      { encoding: 'base64', commitment: 'confirmed' }
    ])
    res.value.forEach((value, j) => {
      out.push(value
        ? {
            pubkey: chunk[j]!,
            lamports: value.lamports,
            owner: value.owner,
            data: Buffer.from(value.data[0], 'base64'),
            executable: value.executable
          }
        : null)
    })
  }
  return out
}

/** getProgramAccounts with memcmp filters. Heavy on the RPC side — public endpoints
 *  often refuse it for big programs, so callers treat a failure as "could not scan",
 *  never as "nothing there". */
export async function getProgramAccounts(
  settings: SolanaSettings,
  programId: string,
  memcmp: { offset: number; bytes: string }[]
): Promise<RawAccount[]> {
  const res = await rpcCall<{ pubkey: string; account: RpcAccountValue }[]>(settings, 'getProgramAccounts', [
    programId,
    { encoding: 'base64', commitment: 'confirmed', filters: memcmp.map(m => ({ memcmp: m })) }
  ], 2)
  return res.map(({ pubkey, account }) => ({
    pubkey,
    lamports: account.lamports,
    owner: account.owner,
    data: Buffer.from(account.data[0], 'base64'),
    executable: account.executable
  }))
}

export async function getAccount(settings: SolanaSettings, pubkey: string): Promise<RawAccount | null> {
  return (await getAccounts(settings, [pubkey]))[0] ?? null
}

/** Decode a governance account with the SDK parser. Throws if the account is not of
 *  that class (wrong address, or not owned by the governance program). */
export function decodeGovernance<T>(cls: unknown, raw: RawAccount, programId: string): T {
  if (raw.owner !== programId) throw new Error(`account ${raw.pubkey} is not owned by the governance program`)
  const parse = GovernanceAccountParser(cls as never)
  return parse(new PublicKey(raw.pubkey), {
    data: raw.data,
    owner: new PublicKey(raw.owner),
    lamports: raw.lamports,
    executable: raw.executable
  } as never).account as T
}

export async function latestBlockhash(settings: SolanaSettings): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
  const res = await rpcCall<{ value: { blockhash: string; lastValidBlockHeight: number } }>(settings, 'getLatestBlockhash', [
    { commitment: 'confirmed' }
  ])
  return res.value
}

export async function getBalance(settings: SolanaSettings, pubkey: string): Promise<number> {
  const res = await rpcCall<{ value: number }>(settings, 'getBalance', [pubkey, { commitment: 'confirmed' }])
  return res.value
}

/** Token account balance in base units; 0 when the account does not exist. */
export async function getTokenBalance(settings: SolanaSettings, tokenAccount: string): Promise<bigint> {
  try {
    const res = await rpcCall<{ value: { amount: string } }>(settings, 'getTokenAccountBalance', [tokenAccount, { commitment: 'confirmed' }])
    return BigInt(res.value.amount)
  } catch (err) {
    if (/could not find account|Invalid param/i.test(String((err as Error).message))) return 0n
    throw err
  }
}

export async function getTokenSupply(settings: SolanaSettings, mint: string): Promise<bigint> {
  const res = await rpcCall<{ value: { amount: string } }>(settings, 'getTokenSupply', [mint, { commitment: 'confirmed' }])
  return BigInt(res.value.amount)
}

export interface SimulationResult {
  err: unknown
  logs: string[]
  /** Post-simulation lamports of the requested accounts (same order). */
  lamports: (number | null)[]
}

export async function simulateTransaction(
  settings: SolanaSettings,
  base64Tx: string,
  accounts: string[] = []
): Promise<SimulationResult> {
  const res = await rpcCall<{ value: { err: unknown; logs: string[] | null; accounts: ({ lamports: number } | null)[] | null } }>(
    settings,
    'simulateTransaction',
    [base64Tx, {
      encoding: 'base64',
      sigVerify: true,
      commitment: 'confirmed',
      ...(accounts.length ? { accounts: { encoding: 'base64', addresses: accounts } } : {})
    }]
  )
  return {
    err: res.value.err,
    logs: res.value.logs ?? [],
    lamports: (res.value.accounts ?? []).map(a => (a ? a.lamports : null))
  }
}

/** Broadcast a fully-signed transaction. Preflight stays ON: a transaction that would
 *  fail is reported now with its logs, not discovered later as a burnt fee. */
export async function sendTransaction(settings: SolanaSettings, tx: Transaction | Buffer | Uint8Array): Promise<string> {
  const bytes = 'serialize' in tx ? tx.serialize() : tx
  return rpcCall<string>(settings, 'sendTransaction', [
    Buffer.from(bytes).toString('base64'),
    { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 3 }
  ], 2)
}

export type ConfirmOutcome = { ok: true; slot: number } | { ok: false; reason: 'failed' | 'timeout'; err?: unknown }

/** Poll until `signature` is confirmed (or fails, or `timeoutMs` passes). */
export async function confirmSignature(settings: SolanaSettings, signature: string, timeoutMs = 45_000): Promise<ConfirmOutcome> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await rpcCall<{ value: ({ err: unknown; confirmationStatus?: string; slot: number } | null)[] }>(
      settings,
      'getSignatureStatuses',
      [[signature], { searchTransactionHistory: false }]
    )
    const status = res.value[0]
    if (status) {
      if (status.err) return { ok: false, reason: 'failed', err: status.err }
      if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') {
        return { ok: true, slot: status.slot }
      }
    }
    await sleep(1200)
  }
  return { ok: false, reason: 'timeout' }
}

export async function sendAndConfirm(settings: SolanaSettings, tx: Transaction, timeoutMs?: number): Promise<{ signature: string; outcome: ConfirmOutcome }> {
  const signature = await sendTransaction(settings, tx)
  const outcome = await confirmSignature(settings, signature, timeoutMs)
  return { signature, outcome }
}

/** Recent signatures touching an address (treasury activity). */
export async function recentSignatures(settings: SolanaSettings, address: string, limit = 15): Promise<{ signature: string; blockTime: number | null; err: unknown }[]> {
  return rpcCall(settings, 'getSignaturesForAddress', [address, { limit, commitment: 'confirmed' }])
}
