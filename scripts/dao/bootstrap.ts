// Bootstrap the Nexow DAO on Solana (SPL Governance / Realms v3) and print the env
// block the server needs.
//
//   bun scripts/dao/bootstrap.ts --cluster devnet --out ~/nexow-dao-devnet [--fast] [--test-usdc]
//
// Creates, in order:
//   1. the NXREP community mint (0 decimals; mint authority = the server's MINT
//      AUTHORITY key) and the council mint (0 decimals);
//   2. the realm — both mints are MEMBERSHIP tokens (soulbound: never withdrawable or
//      transferable), community max vote weight = full supply, nobody may create
//      governances by weight (u64::MAX) — only the realm authority;
//   3. council membership: 1 council token minted straight into each council wallet's
//      TokenOwnerRecord (the record is created first, so the owners never sign);
//   4. the TREASURY governance — community votes (YesVotePercentage), council VETO
//      (any 1 of 3), vote tipping Disabled so the cool-off (= veto window) always
//      runs; and the BOUNTY governance — council only (2 of 3), Early tipping;
//   5. both native treasuries (seeded with SOL for account rent) and their USDC
//      token accounts.
//
// Keys: --payer pays for everything (default: the Solana CLI key). The mint
// authority and fee payer keys are GENERATED into --out unless passed, and printed
// as NEXOW_DAO_*_SECRET. Treat that directory as secret. On mainnet you choose the
// council wallets (--council a,b,c) and should move the realm authority to a team
// multisig afterwards.
//
// --fast (devnet only): voting 3 min + cool-off 2 min, for E2E runs. The SDK refuses
// voting times under an hour client-side; the program accepts them (verified on
// devnet, spl-governance 3.1.2), so the encoded value is patched after building.

import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from '@solana/web3.js'
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token'
import BN from 'bn.js'
import fs from 'node:fs'
import path from 'node:path'
import { GovernanceConfig, GoverningTokenConfigAccountArgs, GoverningTokenType, MintMaxVoteWeightSource, VoteThreshold, VoteThresholdType, VoteTipping } from '@realms-today/spl-governance/lib/governance/accounts'
import { withCreateRealm } from '@realms-today/spl-governance/lib/governance/withCreateRealm'
import { withCreateGovernance } from '@realms-today/spl-governance/lib/governance/withCreateGovernance'
import { withCreateNativeTreasury } from '@realms-today/spl-governance/lib/governance/withCreateNativeTreasury'
import { withCreateTokenOwnerRecord } from '@realms-today/spl-governance/lib/governance/withCreateTokenOwnerRecord'
import { withDepositGoverningTokens } from '@realms-today/spl-governance/lib/governance/withDepositGoverningTokens'

const PROGRAM_ID = new PublicKey('GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw')
const V = 3
const U64_MAX = new BN('18446744073709551615')
const USDC = { devnet: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', 'mainnet-beta': 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1]!.startsWith('--')) return process.argv[i + 1]
  return fallback
}
const flag = (name: string) => process.argv.includes(`--${name}`)

if (flag('help') || process.argv.length <= 2) {
  console.log(`Usage: bun scripts/dao/bootstrap.ts --cluster devnet|mainnet-beta --out <dir OUTSIDE the repo>
  [--payer <keypair.json>] [--mint-authority <keypair.json>] [--fee-payer <keypair.json>]
  [--council a,b,c] [--fast] [--test-usdc] [--usdc-mint <mint>] [--rpc <url>]
  [--voting-seconds n] [--cooloff-seconds n] [--bounty-voting-seconds n]
  [--approve-pct n] [--propose-min-weight n] [--deposit-exempt n] [--fee-payer-sol n] [--name <realm name>]`)
  process.exit(0)
}

const cluster = (arg('cluster', 'devnet') === 'mainnet-beta' ? 'mainnet-beta' : 'devnet') as 'devnet' | 'mainnet-beta'
// The RPC follows --cluster, never the environment: bun auto-loads the repo .env,
// whose NEXOW_SOLANA_RPC_URL is the deployment's (mainnet) endpoint — inheriting it
// would run a "devnet" bootstrap against mainnet. Pass --rpc for a paid endpoint.
const rpcUrl = arg('rpc', cluster === 'devnet' ? 'https://api.devnet.solana.com' : 'https://api.mainnet-beta.solana.com')!
// The out dir receives SECRET keys: it must be named explicitly and must not be
// inside this repository's working tree.
const outArg = arg('out')
if (!outArg) throw new Error('--out <dir> is required (keep it outside the repo — it holds the server keys)')
const outDir = path.resolve(outArg)
if (outDir.startsWith(path.resolve(process.cwd()) + path.sep) || outDir === path.resolve(process.cwd())) {
  throw new Error('--out must be outside the repository working tree')
}
const fast = flag('fast')
if (fast && cluster !== 'devnet') throw new Error('--fast is devnet only')
const votingSeconds = Number(arg('voting-seconds', fast ? '180' : String(3 * 86_400)))
const cooloffSeconds = Number(arg('cooloff-seconds', fast ? '120' : '86400'))
const bountyVotingSeconds = Number(arg('bounty-voting-seconds', fast ? '180' : '86400'))
const approvePct = Number(arg('approve-pct', cluster === 'devnet' ? '5' : '10'))
const proposeMinWeight = Number(arg('propose-min-weight', '3'))
const depositExempt = Number(arg('deposit-exempt', '0'))
const realmName = arg('name', cluster === 'devnet' ? `Nexow DAO dev ${Date.now().toString(36)}` : 'Nexow DAO')!
// The realm name is a PDA seed: at most 32 bytes.
if (Buffer.byteLength(realmName, 'utf8') > 32) throw new Error('--name must be at most 32 bytes (it is a PDA seed)')

const connection = new Connection(rpcUrl, 'confirmed')
fs.mkdirSync(outDir, { recursive: true, mode: 0o700 })

function loadKey(file: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf8'))))
}
function keyAt(name: string, provided?: string): Keypair {
  if (provided) return loadKey(provided)
  const file = path.join(outDir, `${name}.json`)
  if (fs.existsSync(file)) return loadKey(file)
  const key = Keypair.generate()
  fs.writeFileSync(file, JSON.stringify([...key.secretKey]), { mode: 0o600 })
  return key
}

const payer = loadKey(arg('payer', path.join(process.env.HOME ?? '', '.config/solana/id.json'))!)
const mintAuthority = keyAt('mint-authority', arg('mint-authority'))
const feePayer = keyAt('fee-payer', arg('fee-payer'))
const councilArg = arg('council')
const councilWallets: PublicKey[] = councilArg
  ? councilArg.split(',').map(s => new PublicKey(s.trim()))
  : cluster === 'devnet'
    ? [keyAt('council-1'), keyAt('council-2'), keyAt('council-3')].map(k => k.publicKey)
    : (() => { throw new Error('--council a,b,c is required on mainnet') })()

const log = (...a: unknown[]) => console.log('[dao:bootstrap]', ...a)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function send(ixs: TransactionInstruction[], signers: Keypair[], label: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const tx = new Transaction().add(...ixs)
      tx.feePayer = signers[0]!.publicKey
      const sig = await sendAndConfirmTransaction(connection, tx, signers, { commitment: 'confirmed' })
      log(label, sig)
      return sig
    } catch (err) {
      const msg = String((err as Error).message ?? err)
      if (/429|Too Many|fetch failed|block height exceeded|Blockhash not found/i.test(msg) && attempt < 6) {
        await sleep(2000 * (attempt + 1))
        continue
      }
      throw err
    }
  }
}

function patchVotingTime(ixs: TransactionInstruction[], seconds: number) {
  if (seconds >= 3600) return
  const data = ixs[ixs.length - 1]!.data
  const needle = Buffer.from([0x10, 0x0e, 0, 0]) // 3600 as u32 LE
  const at = data.indexOf(needle)
  if (at < 0 || data.indexOf(needle, at + 1) >= 0) throw new Error('could not locate baseVotingTime to patch')
  data.writeUInt32LE(seconds, at)
}

async function createGovernanceWith(realm: PublicKey, tor: PublicKey, config: GovernanceConfig, label: string): Promise<PublicKey> {
  const want = config.baseVotingTime
  if (want < 3600) config.baseVotingTime = 3600
  const ixs: TransactionInstruction[] = []
  const governance = await withCreateGovernance(ixs, PROGRAM_ID, V, realm, undefined, config, tor, payer.publicKey, payer.publicKey)
  patchVotingTime(ixs, want)
  await send(ixs, [payer], label)
  return governance
}

async function main() {
  log(`cluster ${cluster} · rpc ${rpcUrl} · out ${outDir}`)
  const balance = await connection.getBalance(payer.publicKey)
  log(`payer ${payer.publicKey.toBase58()} has ${balance / LAMPORTS_PER_SOL} SOL`)
  if (balance < 1.2 * LAMPORTS_PER_SOL) throw new Error('payer needs at least ~1.2 SOL')

  // Fee payer float (sponsored votes, finalize/execute, member records).
  const float = Math.round(Number(arg('fee-payer-sol', '0.5')) * LAMPORTS_PER_SOL)
  const current = await connection.getBalance(feePayer.publicKey)
  if (current < float) {
    await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: feePayer.publicKey, lamports: float - current })], [payer], 'fund fee payer')
  }

  const communityMint = await createMint(connection, payer, mintAuthority.publicKey, null, 0)
  const councilMint = await createMint(connection, payer, payer.publicKey, null, 0)
  log('NXREP community mint', communityMint.toBase58(), '· council mint', councilMint.toBase58())

  const membership = new GoverningTokenConfigAccountArgs({ voterWeightAddin: undefined, maxVoterWeightAddin: undefined, tokenType: GoverningTokenType.Membership })
  let ixs: TransactionInstruction[] = []
  const realm = await withCreateRealm(ixs, PROGRAM_ID, V, realmName, payer.publicKey, communityMint, payer.publicKey, councilMint,
    MintMaxVoteWeightSource.FULL_SUPPLY_FRACTION, U64_MAX, membership, membership)
  await send(ixs, [payer], `realm "${realmName}"`)

  ixs = []
  for (const wallet of councilWallets) {
    await withCreateTokenOwnerRecord(ixs, PROGRAM_ID, V, realm, wallet, councilMint, payer.publicKey)
    await withDepositGoverningTokens(ixs, PROGRAM_ID, V, realm, councilMint, councilMint, wallet, payer.publicKey, payer.publicKey, new BN(1), false)
  }
  await send(ixs, [payer], `council (${councilWallets.length} wallets)`)

  ixs = []
  const authorityTor = await withCreateTokenOwnerRecord(ixs, PROGRAM_ID, V, realm, payer.publicKey, communityMint, payer.publicKey)
  await send(ixs, [payer], 'realm authority record')

  const disabled = new VoteThreshold({ type: VoteThresholdType.Disabled })
  const pct = (value: number) => new VoteThreshold({ type: VoteThresholdType.YesVotePercentage, value })
  const treasuryGovernance = await createGovernanceWith(realm, authorityTor, new GovernanceConfig({
    communityVoteThreshold: pct(approvePct),
    minCommunityTokensToCreateProposal: new BN(proposeMinWeight),
    minInstructionHoldUpTime: 0,
    baseVotingTime: votingSeconds,
    communityVoteTipping: VoteTipping.Disabled,
    minCouncilTokensToCreateProposal: U64_MAX,
    councilVoteThreshold: disabled,
    councilVetoVoteThreshold: pct(33),
    communityVetoVoteThreshold: disabled,
    councilVoteTipping: VoteTipping.Disabled,
    votingCoolOffTime: cooloffSeconds,
    depositExemptProposalCount: depositExempt
  }), `treasury governance (vote ${votingSeconds}s, veto window ${cooloffSeconds}s)`)

  const bountyGovernance = await createGovernanceWith(realm, authorityTor, new GovernanceConfig({
    communityVoteThreshold: disabled,
    minCommunityTokensToCreateProposal: U64_MAX,
    minInstructionHoldUpTime: 0,
    baseVotingTime: bountyVotingSeconds,
    communityVoteTipping: VoteTipping.Disabled,
    minCouncilTokensToCreateProposal: new BN(1),
    councilVoteThreshold: pct(66),
    councilVetoVoteThreshold: disabled,
    communityVetoVoteThreshold: disabled,
    councilVoteTipping: VoteTipping.Early,
    votingCoolOffTime: 0,
    depositExemptProposalCount: 10
  }), 'bounty governance (council 2 of 3)')

  ixs = []
  const treasuryNative = await withCreateNativeTreasury(ixs, PROGRAM_ID, V, treasuryGovernance, payer.publicKey)
  const escrowNative = await withCreateNativeTreasury(ixs, PROGRAM_ID, V, bountyGovernance, payer.publicKey)
  // SOL for the token-account rent the treasuries pay when they first pay someone.
  ixs.push(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: treasuryNative, lamports: 0.05 * LAMPORTS_PER_SOL }))
  ixs.push(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: escrowNative, lamports: 0.03 * LAMPORTS_PER_SOL }))
  await send(ixs, [payer], 'native treasuries')

  let usdcMint = new PublicKey(arg('usdc-mint', USDC[cluster])!)
  if (flag('test-usdc')) {
    if (cluster !== 'devnet') throw new Error('--test-usdc is devnet only')
    usdcMint = await createMint(connection, payer, payer.publicKey, null, 6)
    log('test USDC mint', usdcMint.toBase58(), '(payer is its mint authority)')
  }
  const treasuryAta = await getOrCreateAssociatedTokenAccount(connection, payer, usdcMint, treasuryNative, true)
  const escrowAta = await getOrCreateAssociatedTokenAccount(connection, payer, usdcMint, escrowNative, true)
  if (flag('test-usdc')) await mintTo(connection, payer, usdcMint, treasuryAta.address, payer, 1_000_000_000)

  const env = [
    `NEXOW_SOLANA_CLUSTER=${cluster}`,
    ...(flag('test-usdc') ? [`NEXOW_USDC_MINT=${usdcMint.toBase58()}`] : []),
    `NEXOW_DAO_REALM=${realm.toBase58()}`,
    `NEXOW_DAO_COMMUNITY_MINT=${communityMint.toBase58()}`,
    `NEXOW_DAO_COUNCIL_MINT=${councilMint.toBase58()}`,
    `NEXOW_DAO_TREASURY_GOVERNANCE=${treasuryGovernance.toBase58()}`,
    `NEXOW_DAO_BOUNTY_GOVERNANCE=${bountyGovernance.toBase58()}`,
    `NEXOW_DAO_COUNCIL_WALLETS=${councilWallets.map(w => w.toBase58()).join(',')}`,
    `NEXOW_DAO_FEE_PAYER_SECRET=${JSON.stringify([...feePayer.secretKey])}`,
    `NEXOW_DAO_MINT_AUTHORITY_SECRET=${JSON.stringify([...mintAuthority.secretKey])}`
  ].join('\n')
  fs.writeFileSync(path.join(outDir, 'dao.env'), `${env}\n`, { mode: 0o600 })
  fs.writeFileSync(path.join(outDir, 'addresses.json'), JSON.stringify({
    cluster, realm: realm.toBase58(), communityMint: communityMint.toBase58(), councilMint: councilMint.toBase58(),
    treasuryGovernance: treasuryGovernance.toBase58(), bountyGovernance: bountyGovernance.toBase58(),
    treasuryNative: treasuryNative.toBase58(), treasuryUsdc: treasuryAta.address.toBase58(),
    escrowNative: escrowNative.toBase58(), escrowUsdc: escrowAta.address.toBase58(), usdcMint: usdcMint.toBase58(),
    feePayer: feePayer.publicKey.toBase58(), mintAuthority: mintAuthority.publicKey.toBase58(),
    council: councilWallets.map(w => w.toBase58()), realmAuthority: payer.publicKey.toBase58()
  }, null, 2))
  log(`done. env written to ${path.join(outDir, 'dao.env')} (SECRET — contains both server keys)`)
  if (cluster === 'mainnet-beta') {
    log('NEXT (mainnet): fund the fee payer, move the realm authority to the team multisig, push dao.env to the Worker secrets.')
  }
}

main().catch((err) => {
  console.error('[dao:bootstrap] failed', err)
  process.exit(1)
})
