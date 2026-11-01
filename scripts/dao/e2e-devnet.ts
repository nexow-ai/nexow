// HTTP end-to-end check of the DAO against a devnet realm. Every step goes through
// the real /api/dao/* routes of a running Nexow server, as disposable accounts in the
// project's Supabase, with test wallets that sign the way Phantom would.
//
//   bun scripts/dao/bootstrap.ts --cluster devnet --out <dir> --fast --test-usdc
//   bun scripts/dao/e2e-devnet.ts prepare --out <dir>
//       writes <dir>/e2e-state.json and prints the NEXOW_DAO_DEVNET_WEIGHTS line
//   start a server with <dir>/dao.env + that line (+ NEXOW_DAO_RPM=600) on Node —
//       the public devnet RPC refuses Cloudflare Workers
//   bun scripts/dao/e2e-devnet.ts run --out <dir> --base http://localhost:3317
//   bun scripts/dao/e2e-devnet.ts cleanup --out <dir> --base ...   (after an aborted run)
//
// Covered: join (link + weight minted on chain), credits pool contribution
// (idempotent), a roadmap proposal vetoed by the council, a forged sponsored vote
// refused, the one-live-proposal and one-vote rules, a USDC + credits grant voted,
// finalized and executed, a bounty funded into escrow, claimed, submitted and paid
// out by 2 of 3 council wallets, and a wallet switch (weight revoked at once, the new
// wallet waits out the cooldown).
//
// The Supabase project is SHARED with the deployed apps, so the run cleans up after
// itself: members unlinked (their weight revoked on chain), DAO rows deleted, accounts
// deleted, the test wallets' USDC returned to the treasury and their SOL to the
// funder. It never proposes a dao_fee_bps change — live checkout reads that.
//
// Run from the repo root: bun loads .env, which is where the Supabase URL and keys
// come from. Solana settings never come from .env (it points at mainnet).

import { ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import { createCloseAccountInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { createClient } from '@supabase/supabase-js'
import bs58 from 'bs58'
import nacl from 'tweetnacl'
import fs from 'node:fs'
import path from 'node:path'
import { daoLinkMessage } from '../../app/dao/messages'
import type { DaoBountyView, DaoBuiltProposal, DaoBuiltVote, DaoConfig, DaoMembership, DaoProposalView } from '../../app/dao/types'

type Role = 'author' | 'voter' | 'recipient' | 'council1' | 'council2'
const ROLES: Role[] = ['author', 'voter', 'recipient', 'council1', 'council2']
const TAG: Record<Role, string> = { author: 'auth', voter: 'vote', recipient: 'recp', council1: 'cou1', council2: 'cou2' }
/** Devnet weight overrides the server must be started with (reputation can't be faked otherwise). */
const WEIGHTS: Partial<Record<Role, number>> = { author: 8, voter: 3, recipient: 3 }

interface Account { id: string; email: string; password: string; username: string; secret?: number[] }
interface State {
  realm: string
  preparedAt: string
  accounts: Record<Role, Account>
  /** The author's second wallet, for the wallet-switch step. */
  switchSecret: number[]
  /** Roles whose auth user exists (so cleanup knows what to delete). */
  created: Role[]
  proposals: string[]
}

const mode = process.argv[2]
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const outDir = path.resolve(arg('out') ?? '')
const statePath = path.join(outDir, 'e2e-state.json')
const addresses = JSON.parse(fs.readFileSync(path.join(outDir, 'addresses.json'), 'utf8'))
if (addresses.cluster !== 'devnet') throw new Error('e2e-devnet is devnet only')
const loadKey = (file: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf8'))))
const log = (...a: unknown[]) => console.log('[dao:e2e]', ...a)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

function readState(): State {
  return JSON.parse(fs.readFileSync(statePath, 'utf8')) as State
}
function saveState(state: State) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 })
}

// ── prepare ──────────────────────────────────────────────────────────────────────

if (mode === 'prepare') {
  if (fs.existsSync(statePath) && readState().created.length && !process.argv.includes('--force')) {
    throw new Error(`${statePath} has accounts that were never cleaned up: run cleanup first (or --force)`)
  }
  const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 6)
  const accounts = {} as Record<Role, Account>
  for (const role of ROLES) {
    accounts[role] = {
      id: crypto.randomUUID(),
      email: `dao-e2e-${TAG[role]}-${suffix}@example.com`,
      password: bs58.encode(nacl.randomBytes(18)),
      username: `daoe2e_${TAG[role]}_${suffix}`,
      ...(role.startsWith('council') ? {} : { secret: Array.from(Keypair.generate().secretKey) })
    }
  }
  const state: State = {
    realm: addresses.realm,
    preparedAt: new Date().toISOString(),
    accounts,
    switchSecret: Array.from(Keypair.generate().secretKey),
    created: [],
    proposals: []
  }
  saveState(state)
  const weights = Object.fromEntries(Object.entries(WEIGHTS).map(([role, w]) => [accounts[role as Role].id, w]))
  log(`wrote ${statePath}`)
  console.log(`NEXOW_DAO_DEVNET_WEIGHTS=${JSON.stringify(weights)}`)
  process.exit(0)
}

if (mode !== 'run' && mode !== 'cleanup') {
  console.error('usage: e2e-devnet.ts prepare|run|cleanup --out <dir> [--base <url>] [--funder <keypair.json>] [--rpc <url>]')
  process.exit(2)
}

// ── shared plumbing for run + cleanup ───────────────────────────────────────────

const base = (arg('base') ?? 'http://localhost:3317').replace(/\/$/, '')
const conn = new Connection(arg('rpc') ?? 'https://api.devnet.solana.com', 'confirmed')
const funder = loadKey(arg('funder') ?? path.join(outDir, 'fee-payer.json'))
const usdcMint = new PublicKey(addresses.usdcMint)
const state = readState()
if (state.realm !== addresses.realm) throw new Error('state file belongs to another realm')

const SUPA_URL = process.env.NUXT_PUBLIC_SUPABASE_URL
const SUPA_ANON = process.env.NUXT_PUBLIC_SUPABASE_KEY
const SUPA_SECRET = process.env.NUXT_SUPABASE_SECRET_KEY
if (!SUPA_URL || !SUPA_ANON || !SUPA_SECRET) throw new Error('run from the repo root: needs the Supabase URL and keys from .env')
const noSession = { auth: { persistSession: false, autoRefreshToken: false } }
const admin = createClient(SUPA_URL, SUPA_SECRET, noSession)

const wallets: Record<Role, Keypair> = {
  author: Keypair.fromSecretKey(Uint8Array.from(state.accounts.author.secret!)),
  voter: Keypair.fromSecretKey(Uint8Array.from(state.accounts.voter.secret!)),
  recipient: Keypair.fromSecretKey(Uint8Array.from(state.accounts.recipient.secret!)),
  council1: loadKey(path.join(outDir, 'council-1.json')),
  council2: loadKey(path.join(outDir, 'council-2.json'))
}
const switchWallet = Keypair.fromSecretKey(Uint8Array.from(state.switchSecret))
const tokens = {} as Record<Role, string>

class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

async function api<T>(method: 'GET' | 'POST', route: string, opts: { as?: Role; body?: unknown; anonymous?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (opts.as && !opts.anonymous) headers.authorization = `Bearer ${tokens[opts.as]}`
  const res = await fetch(base + route, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
  const text = await res.text()
  let json: { data?: { code?: string; detail?: string }; statusMessage?: string } | null = null
  try {
    json = JSON.parse(text)
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const code = json?.data?.code ?? json?.statusMessage ?? String(res.status)
    const detail = json?.data?.detail ? ` (${json.data.detail})` : ''
    throw new ApiError(res.status, code, `${method} ${route} → ${res.status} ${code}${detail}`)
  }
  return json as T
}

const failures: string[] = []
function check(ok: boolean, label: string, detail?: unknown) {
  console.log(ok ? '  ✓' : '  ✗', label, ok || detail === undefined ? '' : JSON.stringify(detail))
  if (!ok) failures.push(label)
}

async function expectRefusal(promise: Promise<unknown>, status: number, code: string, label: string) {
  try {
    await promise
    check(false, label, 'request succeeded')
  } catch (err) {
    const e = err as ApiError
    check(e instanceof ApiError && e.status === status && e.code === code, label, { status: e.status, code: e.code, message: e.message })
  }
}

async function signIn(role: Role): Promise<string> {
  const a = state.accounts[role]
  const anon = createClient(SUPA_URL!, SUPA_ANON!, noSession)
  const { data, error } = await anon.auth.signInWithPassword({ email: a.email, password: a.password })
  if (error || !data.session) throw new Error(`sign in ${role}: ${error?.message ?? 'no session'}`)
  return data.session.access_token
}

// Chain helpers (the script's own reads and transfers; the server reads on its own).

async function waitSig(signature: string, label: string) {
  for (let i = 0; i < 60; i++) {
    const { value } = await conn.getSignatureStatuses([signature])
    const s = value[0]
    if (s?.err) throw new Error(`${label}: failed on chain ${JSON.stringify(s.err)}`)
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return
    await sleep(1000)
  }
  throw new Error(`${label}: not confirmed in 60s (${signature})`)
}

async function sendKeys(tx: Transaction, signers: Keypair[], label: string): Promise<string> {
  tx.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash
  tx.feePayer = signers[0]!.publicKey
  tx.sign(...signers)
  const sig = await conn.sendRawTransaction(tx.serialize())
  await waitSig(sig, label)
  return sig
}

/** Bring `who` up to at least `lamports`, paid by the funder. */
async function topUp(who: PublicKey, lamports: number) {
  const balance = await conn.getBalance(who)
  if (balance >= lamports) return
  const amount = lamports - balance + 2_000_000
  await sendKeys(new Transaction().add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: who, lamports: amount })), [funder], `fund ${who.toBase58().slice(0, 6)}`)
}

async function usdcOf(owner: PublicKey): Promise<bigint> {
  const { value } = await conn.getParsedTokenAccountsByOwner(owner, { mint: usdcMint })
  return value.reduce((sum, a) => sum + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n)
}
async function tokenAmount(account: string): Promise<bigint> {
  try {
    return BigInt((await conn.getTokenAccountBalance(new PublicKey(account))).value.amount)
  } catch {
    return 0n
  }
}
async function supplyOf(mint: string): Promise<bigint> {
  return BigInt((await conn.getTokenSupply(new PublicKey(mint))).value.amount)
}

async function pool(): Promise<{ balance: number; reserved: number }> {
  const { data, error } = await admin.from('dao_credit_pool').select('balance, reserved').eq('id', 1).maybeSingle()
  if (error) throw new Error(`read pool: ${error.message}`)
  return { balance: Number(data?.balance ?? 0), reserved: Number(data?.reserved ?? 0) }
}
async function creditsOf(userId: string): Promise<number> {
  const { data } = await admin.from('credit_accounts').select('balance').eq('user_id', userId).maybeSingle()
  return Number(data?.balance ?? 0)
}

/** What a wallet does with a transaction the server built: sign it, hand it back. */
function signB64(b64: string, signer: Keypair): string {
  const tx = Transaction.from(Buffer.from(b64, 'base64'))
  tx.partialSign(signer)
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')
}

async function link(role: Role, kp: Keypair): Promise<DaoMembership> {
  const wallet = kp.publicKey.toBase58()
  const message = new TextEncoder().encode(daoLinkMessage(wallet, state.accounts[role].id))
  const signature = bs58.encode(nacl.sign.detached(message, kp.secretKey))
  return api<DaoMembership>('POST', '/api/dao/members/link', { as: role, body: { wallet, signature } })
}

async function submitDraft(role: Role, signer: Keypair, built: DaoBuiltProposal): Promise<DaoProposalView> {
  state.proposals.push(built.proposalId)
  saveState(state)
  await topUp(signer.publicKey, built.estimatedCostLamports + 0.01 * LAMPORTS_PER_SOL)
  const transactions = built.transactions.map(t => signB64(t, signer))
  return api<DaoProposalView>('POST', `/api/dao/proposals/${built.proposalId}/submit`, { as: role, body: { transactions } })
}

async function propose(role: Role, input: { kind: string; title: string; body: string; payload: Record<string, unknown> }) {
  const built = await api<DaoBuiltProposal>('POST', '/api/dao/proposals', { as: role, body: input })
  return submitDraft(role, wallets[role], built)
}

async function sponsoredVote(role: Role, proposalId: string, choice: 'approve' | 'deny') {
  const built = await api<DaoBuiltVote>('POST', '/api/dao/votes/build', { as: role, body: { proposalId, choice } })
  if (!built.sponsored) throw new Error(`${role} vote on ${proposalId} was not sponsored`)
  return api<{ status: string }>('POST', '/api/dao/votes/submit', { as: role, body: { voteId: built.voteId, transaction: signB64(built.transactions[0]!, wallets[role]) } })
}

/** Council votes are paid and SENT by the council wallet, then reported. */
async function councilVote(role: Role, proposalId: string, choice: 'approve' | 'veto') {
  const built = await api<DaoBuiltVote>('POST', '/api/dao/votes/build', { as: role, body: { proposalId, choice } })
  if (built.sponsored) throw new Error('council votes must not be sponsored')
  await topUp(wallets[role].publicKey, 0.02 * LAMPORTS_PER_SOL)
  const tx = Transaction.from(Buffer.from(built.transactions[0]!, 'base64'))
  tx.partialSign(wallets[role])
  const signature = await conn.sendRawTransaction(tx.serialize())
  await waitSig(signature, `${role} ${choice}`)
  return api<{ status: string }>('POST', '/api/dao/votes/confirm', { as: role, body: { voteId: built.voteId, signature } })
}

/** Poll the per-proposal sync (it finalizes, executes and applies effects) until `done`. */
async function refreshUntil(id: string, done: (p: DaoProposalView) => boolean, deadline: number, label: string): Promise<DaoProposalView> {
  let last: DaoProposalView | null = null
  while (Date.now() < deadline) {
    try {
      last = await api<DaoProposalView>('POST', `/api/dao/proposals/${id}/refresh`)
      if (done(last)) return last
    } catch (err) {
      log(`${label}: refresh failed, retrying —`, (err as Error).message)
    }
    await sleep(11_000)
  }
  throw new Error(`${label}: timed out in state ${last?.state ?? 'unknown'}`)
}

// ── cleanup ──────────────────────────────────────────────────────────────────────

async function cleanup() {
  log('cleanup')
  const created = [...new Set(state.created)]
  const userIds = created.map(r => state.accounts[r].id)

  // 1. Leave the DAO: unlink revokes the weight on chain (the DB rows go after).
  for (const role of created) {
    try {
      tokens[role] ??= await signIn(role)
      for (let i = 0; i < 2; i++) {
        const me = await api<DaoMembership>('GET', '/api/dao/me', { as: role })
        if (!me.linked) break
        await api('POST', '/api/dao/members/unlink', { as: role })
      }
    } catch (err) {
      log(`  unlink ${role} failed —`, (err as Error).message)
    }
  }

  // 2. One last sync per proposal, so finished ones refund their deposits.
  for (const id of state.proposals) {
    await api('POST', `/api/dao/proposals/${id}/refresh`).catch(() => {})
  }

  // 3. Give the treasury its USDC back and close the test token accounts.
  for (const role of ['author', 'voter', 'recipient'] as Role[]) {
    const kp = wallets[role]
    try {
      const { value } = await conn.getParsedTokenAccountsByOwner(kp.publicKey, { mint: usdcMint })
      for (const acc of value) {
        const amount = BigInt(acc.account.data.parsed.info.tokenAmount.amount)
        const tx = new Transaction()
        if (amount > 0n) {
          tx.add(createTransferCheckedInstruction(acc.pubkey, usdcMint, new PublicKey(addresses.treasuryUsdc), kp.publicKey, amount, 6))
        }
        tx.add(createCloseAccountInstruction(acc.pubkey, kp.publicKey, kp.publicKey))
        await topUp(kp.publicKey, 3_000_000)
        await sendKeys(tx, [kp], `return USDC from ${role}`)
        log(`  returned ${Number(amount) / 1e6} USDC from ${role} to the treasury`)
      }
    } catch (err) {
      log(`  USDC sweep ${role} failed —`, (err as Error).message)
    }
  }

  // 4. Every lamport back to the funder.
  for (const kp of [wallets.author, wallets.voter, wallets.recipient, switchWallet]) {
    try {
      const balance = await conn.getBalance(kp.publicKey)
      if (balance <= 5000) continue
      await sendKeys(new Transaction().add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: funder.publicKey, lamports: balance - 5000 })), [kp], 'sweep SOL')
    } catch (err) {
      log(`  SOL sweep ${kp.publicKey.toBase58().slice(0, 6)} failed —`, (err as Error).message)
    }
  }

  // 5. Database rows, then the accounts (posts, notifications, credits cascade).
  const ids = state.proposals
  const del = async (table: string, column: string, values: string[]) => {
    if (!values.length) return
    const { error } = await admin.from(table).delete().in(column, values)
    if (error) log(`  delete ${table} failed —`, error.message)
  }
  if (userIds.length) {
    const { data: authored } = await admin.from('dao_proposals').select('id').in('author_id', userIds)
    for (const r of authored ?? []) if (!ids.includes(r.id)) ids.push(r.id)
  }
  await del('dao_credit_pool_ledger', 'proposal_id', ids)
  await del('dao_credit_pool_ledger', 'user_id', userIds)
  await del('dao_proposals', 'id', ids)
  await del('dao_members', 'user_id', userIds)
  for (const role of created) {
    const { error } = await admin.auth.admin.deleteUser(state.accounts[role].id)
    if (error && !/not.?found/i.test(error.message)) log(`  delete user ${role} failed —`, error.message)
  }
  state.created = []
  state.proposals = []
  saveState(state)
}

if (mode === 'cleanup') {
  await cleanup()
  log('cleanup done')
  process.exit(0)
}

// ── run ──────────────────────────────────────────────────────────────────────────

const cfg = await api<DaoConfig>('GET', '/api/dao/config')
if (!cfg.enabled) throw new Error(`the server's DAO is off (${cfg.reason ?? 'unknown'})`)
if (cfg.cluster !== 'devnet') throw new Error('refusing: the server is not on devnet')
if (cfg.realm !== addresses.realm) throw new Error(`the server runs realm ${cfg.realm}, not ${addresses.realm}`)
if (state.created.length) throw new Error('state has accounts from an earlier run: run cleanup, then prepare')
log(`server ${base} · realm ${cfg.realm} · voting ${cfg.votingTime}s + cool-off ${cfg.cooloffTime}s`)

const start = Date.now()
const baseline = {
  pool: await pool(),
  supply: await supplyOf(cfg.communityMint),
  treasuryUsdc: await tokenAmount(cfg.treasury.usdc),
  escrowUsdc: await tokenAmount(cfg.escrow.usdc)
}
log('baseline', { ...baseline, supply: String(baseline.supply), treasuryUsdc: String(baseline.treasuryUsdc), escrowUsdc: String(baseline.escrowUsdc) })
const GRANT_CENTS = 50
const GRANT_CREDITS = 3
const BOUNTY_CENTS = 30
const BOUNTY_CREDITS = 2
if (baseline.treasuryUsdc < BigInt((GRANT_CENTS + BOUNTY_CENTS) * 10_000)) throw new Error('the devnet treasury needs at least 0.80 USDC')

try {
  // Accounts ─────────────────────────────────────────────────────────────────
  log('1. accounts')
  for (const role of ROLES) {
    const a = state.accounts[role]
    const { error } = await admin.auth.admin.createUser({ id: a.id, email: a.email, password: a.password, email_confirm: true })
    if (error) throw new Error(`create ${role}: ${error.message}`)
    state.created.push(role)
    saveState(state)
    const { data: rows, error: nameErr } = await admin.from('profiles').update({ username: a.username }).eq('id', a.id).select('id')
    if (nameErr || !rows?.length) throw new Error(`set username for ${role}: ${nameErr?.message ?? 'no profile row'}`)
    tokens[role] = await signIn(role)
  }
  const recipientCredits0 = await creditsOf(state.accounts.recipient.id)
  await expectRefusal(api('GET', '/api/dao/me', { anonymous: true }), 401, 'Sign in to take part in the DAO', 'signed-out callers are refused')

  // Join ─────────────────────────────────────────────────────────────────────
  log('2. join')
  for (const role of ROLES) {
    const m = await link(role, wallets[role])
    const want = WEIGHTS[role] ?? 0
    check(m.linked && m.mintedWeight === want, `${role} linked with weight ${want} on chain`, m)
    if (role.startsWith('council')) check(m.isCouncil, `${role} recognised as council`, m)
  }
  const joined = await supplyOf(cfg.communityMint)
  check(joined - baseline.supply === 14n, 'NXREP supply grew by exactly the minted weight (14)', String(joined - baseline.supply))
  await expectRefusal(link('voter', Keypair.generate()), 400, 'signature_invalid', 'a signature by another key is refused')

  // Credits pool ──────────────────────────────────────────────────────────────
  log('3. credits pool')
  const key = `e2e-${crypto.randomUUID().slice(0, 8)}`
  const contribution = GRANT_CREDITS + BOUNTY_CREDITS
  const first = await api<{ poolBalance: number }>('POST', '/api/dao/pool/contribute', { as: 'author', body: { amount: contribution, key } })
  const again = await api<{ poolBalance: number }>('POST', '/api/dao/pool/contribute', { as: 'author', body: { amount: contribution, key } })
  check(first.poolBalance === baseline.pool.balance + contribution, `pool grew by ${contribution}`, first)
  check(again.poolBalance === first.poolBalance, 'a retried contribution (same key) counts once', again)

  // Veto path ─────────────────────────────────────────────────────────────────
  log('4. roadmap proposal → council veto')
  const roadmap = await propose('recipient', {
    kind: 'roadmap',
    title: 'E2E: a roadmap idea the council vetoes',
    body: 'Created by scripts/dao/e2e-devnet.ts.',
    payload: { area: 'governance' }
  })
  check(roadmap.state === 'voting', 'roadmap proposal opened for voting', roadmap.state)

  {
    const built = await api<DaoBuiltVote>('POST', '/api/dao/votes/build', { as: 'voter', body: { proposalId: roadmap.id, choice: 'approve' } })
    const tx = Transaction.from(Buffer.from(built.transactions[0]!, 'base64'))
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 59_000 }))
    tx.partialSign(wallets.voter)
    const forged = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')
    await expectRefusal(api('POST', '/api/dao/votes/submit', { as: 'voter', body: { voteId: built.voteId, transaction: forged } }), 400, 'cosign_refused', 'a vote altered after the build is not co-signed')
  }
  const approve = await sponsoredVote('author', roadmap.id, 'approve')
  check(approve.status === 'confirmed', 'sponsored approve vote confirmed', approve)
  const veto = await councilVote('council1', roadmap.id, 'veto')
  check(veto.status === 'confirmed', 'council veto confirmed', veto)
  const vetoed = await refreshUntil(roadmap.id, p => p.state === 'vetoed', Date.now() + 90_000, 'roadmap veto')
  check(vetoed.state === 'vetoed' && vetoed.vetoWeight >= 1, 'roadmap proposal vetoed', vetoed)

  // Grant + bounty ─────────────────────────────────────────────────────────────
  log('5. grant + bounty proposals')
  const grant = await propose('author', {
    kind: 'grant',
    title: 'E2E: grant USDC and credits',
    body: 'Created by scripts/dao/e2e-devnet.ts.',
    payload: { recipientUsername: state.accounts.recipient.username, usdcCents: GRANT_CENTS, credits: GRANT_CREDITS }
  })
  check(grant.state === 'voting', 'grant opened for voting', grant.state)
  await expectRefusal(
    api('POST', '/api/dao/proposals', { as: 'author', body: { kind: 'roadmap', title: 'E2E: second live proposal', body: '', payload: { area: 'other' } } }),
    409, 'active_proposal', 'one live proposal per member'
  )
  const deadlineDay = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
  const bounty = await propose('voter', {
    kind: 'bounty',
    title: 'E2E: a bounty paid in USDC and credits',
    body: 'Created by scripts/dao/e2e-devnet.ts.',
    payload: { usdcCents: BOUNTY_CENTS, credits: BOUNTY_CREDITS, deadline: deadlineDay }
  })
  check(bounty.state === 'voting', 'bounty opened for voting', bounty.state)

  for (const role of ['author', 'voter'] as Role[]) {
    for (const p of [grant, bounty]) {
      const v = await sponsoredVote(role, p.id, 'approve')
      check(v.status === 'confirmed', `${role} approved "${p.title}"`, v)
    }
  }
  await expectRefusal(api('POST', '/api/dao/votes/build', { as: 'author', body: { proposalId: grant.id, choice: 'deny' } }), 409, 'already_voted', 'one vote per member per proposal')
  await expectRefusal(api('POST', '/api/dao/votes/build', { as: 'voter', body: { proposalId: grant.id, choice: 'veto' } }), 403, 'not_council', 'members cannot veto')

  // Finalize + execute ─────────────────────────────────────────────────────────
  log(`6. waiting out voting + cool-off (~${(cfg.votingTime ?? 0) + (cfg.cooloffTime ?? 0)}s)`)
  const endsAt = Math.max(...[grant, bounty].map(p => Date.parse(p.votingEndsAt ?? '') || Date.now()))
  const settleBy = endsAt + (cfg.cooloffTime ?? 0) * 1000 + 240_000
  const grantDone = await refreshUntil(grant.id, p => p.state === 'completed' || ['defeated', 'vetoed', 'tampered', 'failed'].includes(p.state), settleBy, 'grant')
  check(grantDone.state === 'completed', 'grant finalized and executed', grantDone.state)
  check(grantDone.yesWeight === 11, 'grant tally mirrored from chain (8 + 3)', grantDone.yesWeight)
  check(await usdcOf(wallets.recipient.publicKey) === BigInt(GRANT_CENTS * 10_000), 'recipient received the grant USDC')
  check(await creditsOf(state.accounts.recipient.id) === recipientCredits0 + GRANT_CREDITS, 'recipient received the grant credits')

  const bountyDone = await refreshUntil(bounty.id, p => p.state === 'completed' || ['defeated', 'vetoed', 'tampered', 'failed'].includes(p.state), settleBy, 'bounty funding')
  check(bountyDone.state === 'completed', 'bounty funding finalized and executed', bountyDone.state)
  check(await tokenAmount(cfg.escrow.usdc) === baseline.escrowUsdc + BigInt(BOUNTY_CENTS * 10_000), 'bounty USDC moved into escrow')
  const afterFunding = await pool()
  check(afterFunding.balance === baseline.pool.balance && afterFunding.reserved === baseline.pool.reserved + BOUNTY_CREDITS, 'pool paid the grant and reserved the bounty credits', afterFunding)

  // Bounty lifecycle ──────────────────────────────────────────────────────────
  log('7. bounty: claim → submit → council payout')
  const board = await api<(DaoBountyView & { title: string })[]>('GET', '/api/dao/bounties?status=all')
  const b0 = board.find(b => b.proposalId === bounty.id)
  check(b0?.status === 'open', 'bounty is open on the board', b0)
  if (!b0) throw new Error('bounty row missing')
  await expectRefusal(api('POST', `/api/dao/bounties/${b0.id}/payout`, { as: 'council1' }), 409, 'bounty_not_open', 'no payout before the work is submitted')
  const claimed = await api<DaoBountyView>('POST', `/api/dao/bounties/${b0.id}/claim`, { as: 'recipient' })
  check(claimed.status === 'claimed', 'recipient claimed the bounty', claimed.status)
  const submitted = await api<DaoBountyView>('POST', `/api/dao/bounties/${b0.id}/submit`, { as: 'recipient', body: { url: 'https://example.com/e2e-work', note: 'E2E submission' } })
  check(submitted.status === 'submitted', 'recipient submitted the work', submitted.status)
  await expectRefusal(api('POST', `/api/dao/bounties/${b0.id}/payout`, { as: 'author' }), 403, 'not_council', 'only the council drafts payouts')

  const payoutBuilt = await api<DaoBuiltProposal>('POST', `/api/dao/bounties/${b0.id}/payout`, { as: 'council1' })
  const payout = await submitDraft('council1', wallets.council1, payoutBuilt)
  check(payout.state === 'voting' && payout.governance === 'bounty', 'payout proposal opened on the Bounty governance', payout)
  for (const role of ['council1', 'council2'] as Role[]) {
    const v = await councilVote(role, payout.id, 'approve')
    check(v.status === 'confirmed', `${role} approved the payout`, v)
  }
  const payoutDone = await refreshUntil(payout.id, p => p.state === 'completed' || ['defeated', 'vetoed', 'tampered', 'failed'].includes(p.state), Date.now() + 180_000, 'payout')
  check(payoutDone.state === 'completed', 'payout passed on 2 of 3 council votes and executed', payoutDone.state)
  const paidBoard = await api<(DaoBountyView & { title: string })[]>('GET', '/api/dao/bounties?status=all')
  check(paidBoard.find(b => b.id === b0.id)?.status === 'paid', 'bounty marked paid')
  check(await usdcOf(wallets.recipient.publicKey) === BigInt((GRANT_CENTS + BOUNTY_CENTS) * 10_000), 'claimant received the bounty USDC')
  check(await creditsOf(state.accounts.recipient.id) === recipientCredits0 + GRANT_CREDITS + BOUNTY_CREDITS, 'claimant received the bounty credits')
  check(await tokenAmount(cfg.escrow.usdc) === baseline.escrowUsdc, 'escrow emptied back to its baseline')
  const afterPayout = await pool()
  check(afterPayout.balance === baseline.pool.balance && afterPayout.reserved === baseline.pool.reserved, 'pool back to its baseline', afterPayout)

  // Wallet switch ─────────────────────────────────────────────────────────────
  log('8. wallet switch')
  await api('POST', '/api/dao/members/unlink', { as: 'author' })
  check(await supplyOf(cfg.communityMint) === joined - 8n, "unlinking revoked the author's 8 votes on chain")
  const switched = await link('author', switchWallet)
  check(switched.linked && switched.mintedWeight === 0 && !!switched.eligibleAt, 'a new wallet waits out the cooldown before it gets weight', switched)
} catch (err) {
  failures.push(`aborted: ${(err as Error).message}`)
  console.error('[dao:e2e] aborted —', err)
} finally {
  await cleanup()
  const endSupply = await supplyOf(cfg.communityMint)
  check(endSupply === baseline.supply, 'NXREP supply back to its baseline after cleanup', String(endSupply))
  const endPool = await pool()
  check(endPool.balance === baseline.pool.balance && endPool.reserved === baseline.pool.reserved, 'credits pool back to its baseline', endPool)
  check(await tokenAmount(cfg.treasury.usdc) === baseline.treasuryUsdc, 'treasury USDC back to its baseline')
}

log(`${failures.length ? 'FAILED' : 'passed'} in ${Math.round((Date.now() - start) / 1000)}s`)
for (const f of failures) log('  ✗', f)
process.exit(failures.length ? 1 : 0)
