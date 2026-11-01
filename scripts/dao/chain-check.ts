// Devnet check of the DAO's SERVER transaction code against the real governance
// program — every builder the routes use, signed the way the routes sign:
//
//   bun scripts/dao/bootstrap.ts --cluster devnet --out <dir> --fast --test-usdc
//   bun scripts/dao/chain-check.ts --out <dir>
//
// Weight sync (mint without owner signature, revoke), proposal create + insert +
// sign-off by the author, SPONSORED votes through the co-sign validator + simulation
// spend check, the mirror's tamper check on real chain accounts, a council veto in
// the cool-off, finalize, execute a USDC grant, fund a bounty into escrow, a council
// payout on the Bounty governance (Early tipping), and deposit refunds. No database:
// this is the chain half of the E2E; the HTTP half needs migrations 0179–0181.

import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'

// server/utils/solana.ts raises Nitro's createError on transport failures.
;(globalThis as { createError?: unknown }).createError = (o: { statusMessage?: string }) => new Error(o?.statusMessage ?? 'error')

const { daoKeys, treasuryAddresses, weightSyncInstructions, serverTx, buildCreateProposal, payloadInstructions, buildVoteTx, finalizeInstructions, executeInstructions, refundDepositInstructions, memberTokenOwnerRecord } = await import('../../server/utils/dao/build')
const { cosignCheck, sha256Hex } = await import('../../server/utils/dao/cosign')
const chain = await import('../../server/utils/dao/chain')
const { checkProposal } = await import('../../server/utils/dao/mirror')
const sdk = await import('../../server/utils/dao/sdk')
const { proposalDescriptionLink, proposalHash } = await import('../../app/dao/payload')
const MAX_SPONSORED_VOTE_LAMPORTS = 1_800_000

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const outDir = path.resolve(arg('out') ?? '')
const addresses = JSON.parse(fs.readFileSync(path.join(outDir, 'addresses.json'), 'utf8'))
if (addresses.cluster !== 'devnet') throw new Error('chain-check is devnet only')
const load = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(outDir, `${name}.json`), 'utf8'))))
const bank = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(process.env.HOME ?? '', '.config/solana/id.json'), 'utf8'))))
const feePayer = load('fee-payer')
const mintAuthority = load('mint-authority')
const council = [load('council-1'), load('council-2'), load('council-3')]
const memberA = Keypair.generate() // author (pays for proposals)
const memberB = Keypair.generate() // voter with 0 SOL (sponsored)
const grantee = Keypair.generate()

const settings = {
  enabled: true, missing: [], programId: 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw',
  solana: { cluster: 'devnet' as const, rpcUrl: arg('rpc') ?? 'https://api.devnet.solana.com', usdcMint: addresses.usdcMint },
  realm: addresses.realm, communityMint: addresses.communityMint, councilMint: addresses.councilMint,
  treasuryGovernance: addresses.treasuryGovernance, bountyGovernance: addresses.bountyGovernance,
  councilWallets: addresses.council, feePayerSecret: '', mintAuthoritySecret: '', origin: 'https://x-dev.nexow.ai', devnetWeights: null
}
const keys = daoKeys(settings as never)
const treasury = await treasuryAddresses(keys)
const results: Record<string, unknown> = {}
const log = (...a: unknown[]) => console.log('[dao:chain-check]', ...a)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const nowSec = () => Math.floor(Date.now() / 1000)

async function sendSigned(tx: Transaction, label: string): Promise<string> {
  const sig = await chain.sendTransaction(settings.solana, tx)
  const outcome = await chain.confirmSignature(settings.solana, sig, 60_000)
  if (!outcome.ok) throw new Error(`${label}: ${outcome.reason} ${JSON.stringify((outcome as { err?: unknown }).err ?? '')}`)
  log(label, sig.slice(0, 20))
  await sleep(500)
  return sig
}
async function server(ixs: Awaited<ReturnType<typeof finalizeInstructions>>, label: string, extra: Keypair[] = []) {
  const { blockhash } = await chain.latestBlockhash(settings.solana)
  const tx = serverTx(ixs, feePayer.publicKey, blockhash)
  tx.sign(feePayer, ...extra)
  return sendSigned(tx, label)
}
async function deposited(wallet: PublicKey, mint = keys.communityMint): Promise<bigint | null> {
  const tor = await memberTokenOwnerRecord(keys, wallet, mint)
  const [raw] = await chain.getAccounts(settings.solana, [tor.toBase58()])
  if (!raw) return null
  const rec = chain.decodeGovernance<{ governingTokenDepositAmount: { toString(): string } }>(sdk.TokenOwnerRecord, raw, settings.programId)
  return BigInt(rec.governingTokenDepositAmount.toString())
}
async function setWeight(wallet: PublicKey, target: number, label: string) {
  const ixs = await weightSyncInstructions(keys, { wallet: wallet.toBase58(), deposited: await deposited(wallet), target }, mintAuthority.publicKey, feePayer.publicKey)
  if (ixs.length) await server(ixs, label, [mintAuthority])
}

type Content = Parameters<typeof proposalHash>[0]
async function propose(author: Keypair, content: Content, governance: 'treasury' | 'bounty') {
  const id = crypto.randomUUID()
  const hash = await proposalHash(content)
  const link = proposalDescriptionLink(settings.origin, id, hash)
  const seed = Keypair.generate().publicKey
  const instructions = payloadInstructions({ keys, treasury }, content.payload)
  const { blockhash } = await chain.latestBlockhash(settings.solana)
  const built = await buildCreateProposal(keys, {
    governance: governance === 'bounty' ? keys.bountyGovernance : keys.treasuryGovernance,
    governingMint: governance === 'bounty' ? keys.councilMint : keys.communityMint,
    author: author.publicKey, seed, name: content.title, descriptionLink: link, instructions, recentBlockhash: blockhash
  })
  for (const [i, tx] of built.transactions.entries()) {
    tx.sign(author)
    await sendSigned(Transaction.from(tx.serialize()), `create ${content.kind} tx${i + 1} (${tx.serialize().length}B)`)
  }
  const row = { id, kind: content.kind, governance, title: content.title, body: content.body, payload: content.payload, payload_hash: hash, description_link: link, token_owner_record: built.tokenOwnerRecord.toBase58(), state: 'voting' }
  return { row, proposal: built.proposal, tor: built.tokenOwnerRecord, instructions }
}

async function mirror(p: Awaited<ReturnType<typeof propose>>) {
  const txPk = await sdk.getProposalTransactionAddress(keys.programId, 3, p.proposal, 0, 0)
  const [rawP, rawTx, rawG] = await chain.getAccounts(settings.solana, [p.proposal.toBase58(), txPk.toBase58(), p.row.governance === 'bounty' ? settings.bountyGovernance : settings.treasuryGovernance])
  const proposal = chain.decodeGovernance(sdk.Proposal, rawP!, settings.programId)
  const gov = chain.decodeGovernance<{ config: { baseVotingTime: number; votingCoolOffTime: number } }>(sdk.Governance, rawG!, settings.programId)
  const ixs = rawTx ? chain.decodeGovernance<{ getAllInstructions(): never[] }>(sdk.ProposalTransaction, rawTx, settings.programId).getAllInstructions() : null
  return checkProposal({ settings: settings as never, keys, treasury, timings: new Map() }, p.row as never, proposal as never, ixs, gov.config)
}

/** Sponsored vote exactly as /api/dao/votes/build + /submit do it. */
async function sponsoredVote(voter: Keypair, p: Awaited<ReturnType<typeof propose>>, choice: 'approve' | 'deny') {
  const { blockhash } = await chain.latestBlockhash(settings.solana)
  const built = await buildVoteTx(keys, { governance: keys.treasuryGovernance, proposal: p.proposal, proposalOwnerRecord: p.tor, voter: voter.publicKey, mint: keys.communityMint, choice, payer: feePayer.publicKey, recentBlockhash: blockhash })
  const messageSha256 = await sha256Hex(built.serializeMessage())
  const builtAt = Date.now()
  // wallet signs (client), wire round trip
  const fromWallet = Transaction.from(built.serialize({ requireAllSignatures: false, verifySignatures: false }))
  fromWallet.partialSign(voter)
  const received = Transaction.from(fromWallet.serialize({ requireAllSignatures: false, verifySignatures: false }))
  const verdict = await cosignCheck(received, { keys, feePayer: feePayer.publicKey, voter: voter.publicKey, proposal: p.proposal, proposalOwnerRecord: p.tor, messageSha256, builtAt })
  if (!verdict.ok) throw new Error(`cosign refused: ${verdict.reason}`)
  received.partialSign(feePayer)
  const wire = received.serialize()
  const before = await chain.getBalance(settings.solana, feePayer.publicKey.toBase58())
  const sim = await chain.simulateTransaction(settings.solana, wire.toString('base64'), [feePayer.publicKey.toBase58()])
  const spend = before - (sim.lamports[0] ?? before)
  if (sim.err || spend > MAX_SPONSORED_VOTE_LAMPORTS) throw new Error(`simulation refused: ${JSON.stringify(sim.err)} spend=${spend}`)
  results.sponsoredVoteSimulatedSpend = spend
  return sendSigned(Transaction.from(wire), `sponsored ${choice} by ${voter.publicKey.toBase58().slice(0, 6)}`)
}

async function selfVote(voter: Keypair, p: Awaited<ReturnType<typeof propose>>, choice: 'approve' | 'deny' | 'veto', mint: PublicKey, governance: PublicKey) {
  const { blockhash } = await chain.latestBlockhash(settings.solana)
  const tx = await buildVoteTx(keys, { governance, proposal: p.proposal, proposalOwnerRecord: p.tor, voter: voter.publicKey, mint, choice, payer: voter.publicKey, recentBlockhash: blockhash })
  tx.sign(voter)
  return sendSigned(tx, `self ${choice} by ${voter.publicKey.toBase58().slice(0, 6)}`)
}

async function waitUntil(t: number, label: string) {
  while (nowSec() < t) {
    log(`waiting ${t - nowSec()}s for ${label}`)
    await sleep(Math.min(20, t - nowSec() + 1) * 1000)
  }
}

async function main() {
  {
    const { blockhash } = await chain.latestBlockhash(settings.solana)
    const tx = new Transaction({ feePayer: bank.publicKey, recentBlockhash: blockhash })
    tx.add(SystemProgram.transfer({ fromPubkey: bank.publicKey, toPubkey: memberA.publicKey, lamports: 1.2 * LAMPORTS_PER_SOL }))
    tx.add(...council.map(c => SystemProgram.transfer({ fromPubkey: bank.publicKey, toPubkey: c.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })))
    tx.sign(bank)
    await sendSigned(tx, 'fund author + council')
  }

  // Weight sync: mint (owner never signs), then verify on chain.
  await setWeight(memberA.publicKey, 3, 'weight A → 3')
  await setWeight(memberB.publicKey, 1, 'weight B → 1')
  await setWeight(grantee.publicKey, 1, 'weight grantee → 1')
  results.weights = { A: String(await deposited(memberA.publicKey)), B: String(await deposited(memberB.publicKey)) }

  // Three proposals: a USDC grant, a bounty funding, and one for the council to veto.
  const grant = await propose(memberA, { kind: 'grant', title: 'Chain check grant', body: 'Pay the grantee 5 USDC', payload: { kind: 'grant', recipientWallet: grantee.publicKey.toBase58(), recipientUserId: null, usdcCents: 500, credits: 0 } }, 'treasury')
  const bounty = await propose(memberA, { kind: 'bounty', title: 'Chain check bounty', body: '', payload: { kind: 'bounty', usdcCents: 300, credits: 0, deadline: '2026-12-31' } }, 'treasury')
  const doomed = await propose(memberA, { kind: 'roadmap', title: 'Chain check veto target', body: '', payload: { kind: 'roadmap', area: 'other' } }, 'treasury')
  results.mirrorAfterCreate = []
  for (const p of [grant, bounty, doomed]) {
    const m = await mirror(p)
    ;(results.mirrorAfterCreate as string[]).push(m.tamperedReason ? `TAMPERED:${m.tamperedReason}` : m.state)
  }

  for (const p of [grant, bounty, doomed]) {
    await sponsoredVote(memberB, p, 'approve')
    await selfVote(memberA, p, 'approve', keys.communityMint, keys.treasuryGovernance)
  }
  results.memberBSolAfterVoting = await chain.getBalance(settings.solana, memberB.publicKey.toBase58())

  // Revoke during voting: allowed; the cast vote keeps its weight.
  await setWeight(grantee.publicKey, 0, 'revoke grantee → 0')
  results.granteeWeightAfterRevoke = String(await deposited(grantee.publicKey))

  const first = await mirror(grant)
  await waitUntil((first.cooloffEndsAt ?? nowSec()) - (await (async () => {
    const [rawG] = await chain.getAccounts(settings.solana, [settings.treasuryGovernance])
    return chain.decodeGovernance<{ config: { votingCoolOffTime: number } }>(sdk.Governance, rawG!, settings.programId).config.votingCoolOffTime
  })()) + 3, 'veto window')
  results.stateInCooloff = (await mirror(doomed)).state
  await selfVote(council[0]!, doomed, 'veto', keys.councilMint, keys.treasuryGovernance)
  results.vetoed = (await mirror(doomed)).state

  await waitUntil((first.cooloffEndsAt ?? nowSec()) + 3, 'cool-off end')
  for (const p of [grant, bounty]) {
    await server(await finalizeInstructions(keys, { governance: keys.treasuryGovernance, proposal: p.proposal, proposalOwnerRecord: p.tor, mint: keys.communityMint }), `finalize ${p.row.kind}`)
    const m = await mirror(p)
    if (!m.needsExecute) throw new Error(`${p.row.kind} not executable: ${m.state} ${m.tamperedReason}`)
    await server(await executeInstructions(keys, { governance: keys.treasuryGovernance, proposal: p.proposal, transactionIndex: 0, instructions: m.executeInstructions }), `execute ${p.row.kind}`)
    results[`${p.row.kind}StateAfterExecute`] = (await mirror(p)).state
  }
  results.granteeUsdc = String(await chain.getTokenBalance(settings.solana, getAssociatedTokenAddressSync(keys.usdcMint, grantee.publicKey).toBase58()))
  results.escrowUsdc = String(await chain.getTokenBalance(settings.solana, treasury.escrowUsdc.toBase58()))

  // Council payout from escrow (Bounty governance: council only, Early tipping).
  const payout = await propose(council[0]!, { kind: 'bounty_payout', title: 'Pay bounty: chain check', body: '', payload: { kind: 'bounty_payout', bountyId: crypto.randomUUID(), claimantUserId: null, claimantWallet: memberB.publicKey.toBase58(), usdcCents: 300, credits: 0 } }, 'bounty')
  await selfVote(council[0]!, payout, 'approve', keys.councilMint, keys.bountyGovernance)
  await selfVote(council[1]!, payout, 'approve', keys.councilMint, keys.bountyGovernance)
  const pm = await mirror(payout)
  results.payoutStateAfterTwoApprovals = pm.state
  if (pm.needsExecute) {
    await server(await executeInstructions(keys, { governance: keys.bountyGovernance, proposal: payout.proposal, transactionIndex: 0, instructions: pm.executeInstructions }), 'execute bounty payout')
  }
  results.claimantUsdc = String(await chain.getTokenBalance(settings.solana, getAssociatedTokenAddressSync(keys.usdcMint, memberB.publicKey).toBase58()))
  results.payoutState = (await mirror(payout)).state

  // Deposit refunds (permissionless).
  const authorBefore = await chain.getBalance(settings.solana, memberA.publicKey.toBase58())
  for (const p of [grant, bounty, doomed]) {
    try {
      await server(await refundDepositInstructions(keys, p.proposal, memberA.publicKey), `refund deposit ${p.row.kind}`)
    } catch (err) {
      log('refund skipped', p.row.kind, String((err as Error).message).slice(0, 120))
    }
  }
  results.authorRefundedLamports = (await chain.getBalance(settings.solana, memberA.publicKey.toBase58())) - authorBefore

  console.log(JSON.stringify(results, null, 2))
}

main().catch((err) => {
  console.error('[dao:chain-check] FAILED', err)
  console.log(JSON.stringify(results, null, 2))
  process.exit(1)
})
