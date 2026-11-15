// Create the NXW token on DEVNET and print the env line the server needs.
//
//   bun scripts/dao/nxw-bootstrap.ts --out ~/nexow-dao-devnet-fast \
//     --mint-authority ~/nexow-dao-devnet-fast/mint-authority.json [--usdc-faucet --usdc-mint <test USDC mint>]
//
// NXW is minted 1:1 for USDC (nexow-web's tokenomics: a 10M open mint at 1 USDC). The
// mint authority is the DAO's server mint-authority key — the same key that mints
// NXREP — so the server can co-sign each mint in the same transaction as the buyer's
// USDC payment (atomic: both or neither). No freeze authority.
//
// --usdc-faucet: hand the TEST USDC mint's authority (held by --payer after
// `bootstrap --test-usdc`) to the same key, so the deployment can run a devnet faucet
// and testers can get USDC to mint with.
//
// Devnet only. A mainnet NXW is a token sale: it waits for the team's decision.

import { Connection, Keypair, PublicKey } from '@solana/web3.js'
import { AuthorityType, createMint, setAuthority } from '@solana/spl-token'
import fs from 'node:fs'
import path from 'node:path'

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1]!.startsWith('--')) return process.argv[i + 1]
  return fallback
}
const flag = (name: string) => process.argv.includes(`--${name}`)
const expand = (p: string) => p.replace(/^~(?=\/|$)/, process.env.HOME ?? '')

const cluster = arg('cluster', 'devnet')
if (cluster !== 'devnet') throw new Error('NXW is devnet-only for now: a mainnet NXW is a token sale and needs the team\'s decision')
const outDir = path.resolve(expand(arg('out') ?? ''))
if (!arg('out')) throw new Error('--out <dir> is required')
const authorityPath = arg('mint-authority')
if (!authorityPath) throw new Error('--mint-authority <keypair.json> is required (the DAO mint-authority key)')

// The RPC follows the cluster, never the repo .env (bun auto-loads it).
const connection = new Connection(arg('rpc', 'https://api.devnet.solana.com')!, 'confirmed')
const load = (file: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(expand(file), 'utf8'))))
const payer = load(arg('payer', path.join(process.env.HOME ?? '', '.config/solana/id.json'))!)
const mintAuthority = load(authorityPath)
const log = (...a: unknown[]) => console.log('[nxw:bootstrap]', ...a)

async function main() {
  log(`payer ${payer.publicKey.toBase58()} has ${(await connection.getBalance(payer.publicKey)) / 1e9} SOL`)
  const mint = await createMint(connection, payer, mintAuthority.publicKey, null, 6)
  log('NXW mint', mint.toBase58(), '· authority', mintAuthority.publicKey.toBase58(), '· 6 decimals · no freeze authority')

  if (flag('usdc-faucet')) {
    const usdc = new PublicKey(arg('usdc-mint') ?? '')
    await setAuthority(connection, payer, usdc, payer, AuthorityType.MintTokens, mintAuthority.publicKey)
    log('test USDC', usdc.toBase58(), 'mint authority →', mintAuthority.publicKey.toBase58(), '(devnet faucet)')
  }

  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'nxw.json'), JSON.stringify({
    cluster, mint: mint.toBase58(), decimals: 6, mintAuthority: mintAuthority.publicKey.toBase58(), usdcFaucet: flag('usdc-faucet')
  }, null, 2))
  console.log(`\nNEXOW_NXW_MINT=${mint.toBase58()}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
