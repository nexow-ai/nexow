// Which DAO this deployment governs: the realm, mints, governances and the two server
// keys, read from env at runtime.
//
// The whole DAO is OFF unless every address is configured — a half-configured DAO
// (say, a realm but no community mint) must not limp along building transactions
// against the wrong accounts. `enabled: false` is the normal state of a deployment
// that has not been bootstrapped yet (scripts/dao/bootstrap.ts prints the env block).
//
// TWO KEYS, NEVER MIXED:
//   * NEXOW_DAO_FEE_PAYER_SECRET   — pays fees/rent; co-signs member transactions
//     (sponsored votes) after the co-sign validator approves the exact bytes. Holds
//     a little SOL and nothing else.
//   * NEXOW_DAO_MINT_AUTHORITY_SECRET — the NXREP mint authority. Signs ONLY the
//     server's own weight-sync transactions, which no member ever touches. Leaking it
//     would let an attacker mint voting power; that is why the council can veto.

import type { H3Event } from 'h3'
import { readEventEnv } from '../runtimeEnv'
import { isPublicSolanaRpc, solanaSettingsFrom, type SolanaSettings } from '../solana'
import { isSolanaAddress } from '../../../app/marketplace/usdc'

export const GOVERNANCE_PROGRAM_ID = 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw'
/** spl-governance program version. Hard-coded: the SDK's version probe simulates a
 *  transaction through a web3.js Connection, which the server never creates. */
export const GOVERNANCE_PROGRAM_VERSION = 3

type Bag = Record<string, unknown> | undefined

export interface DaoSettings {
  enabled: boolean
  /** Why the DAO is disabled (for the config endpoint / logs). */
  missing: string[]
  solana: SolanaSettings
  programId: string
  realm: string
  communityMint: string
  councilMint: string
  treasuryGovernance: string
  bountyGovernance: string
  councilWallets: string[]
  feePayerSecret: string
  mintAuthoritySecret: string
  /** Public origin used in proposal descriptionLinks. */
  origin: string
  /** Devnet-only weight overrides (userId → weight) for E2E runs. Always null on
   *  mainnet: the override is refused there no matter what the env says. */
  devnetWeights: Record<string, number> | null
  /** The NXW token's mint (minted 1:1 for USDC by the DAO's mint authority); '' when
   *  this deployment has none — the minting panel then says it isn't live here. */
  nxwMint: string
}

function bagOf(event?: H3Event): Bag {
  if (event) return (event.context as { cloudflare?: { env?: Record<string, unknown> } }).cloudflare?.env
  return (globalThis as { __env__?: Record<string, unknown> }).__env__
}

function reader(event?: H3Event): (name: string) => string | undefined {
  if (event) return (name: string) => readEventEnv(event, name)
  const bag = bagOf()
  return (name: string) => {
    const fromBag = bag?.[name]
    if (typeof fromBag === 'string' && fromBag.length > 0) return fromBag
    const fromProc = process.env[name]
    return fromProc && fromProc.length > 0 ? fromProc : undefined
  }
}

function runtimeOrigin(): string {
  try {
    const rc = useRuntimeConfig() as unknown as { public?: { publicProfileOrigin?: string } }
    return String(rc.public?.publicProfileOrigin || '')
  } catch {
    return ''
  }
}

function parseDevnetWeights(raw: string | undefined): Record<string, number> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, number> = {}
    for (const [userId, value] of Object.entries(parsed ?? {})) {
      const n = Number(value)
      if (Number.isInteger(n) && n >= 0 && n <= 1000) out[userId.toLowerCase()] = n
    }
    return out
  } catch {
    return null
  }
}

/** Read the DAO settings. Pass the request event in routes; omit it in tasks. */
export function daoSettings(event?: H3Event): DaoSettings {
  const read = reader(event)
  const solana = solanaSettingsFrom(read)
  const addr = (name: string) => (read(name) || '').trim()
  const realm = addr('NEXOW_DAO_REALM')
  const communityMint = addr('NEXOW_DAO_COMMUNITY_MINT')
  const councilMint = addr('NEXOW_DAO_COUNCIL_MINT')
  const treasuryGovernance = addr('NEXOW_DAO_TREASURY_GOVERNANCE')
  const bountyGovernance = addr('NEXOW_DAO_BOUNTY_GOVERNANCE')
  const feePayerSecret = (read('NEXOW_DAO_FEE_PAYER_SECRET') || '').trim()
  const mintAuthoritySecret = (read('NEXOW_DAO_MINT_AUTHORITY_SECRET') || '').trim()
  const councilWallets = (read('NEXOW_DAO_COUNCIL_WALLETS') || '')
    .split(/[\s,]+/)
    .map(w => w.trim())
    .filter(isSolanaAddress)

  const missing: string[] = []
  const need = (name: string, value: string, isAddress = true) => {
    if (!value || (isAddress && !isSolanaAddress(value))) missing.push(name)
  }
  need('NEXOW_DAO_REALM', realm)
  need('NEXOW_DAO_COMMUNITY_MINT', communityMint)
  need('NEXOW_DAO_COUNCIL_MINT', councilMint)
  need('NEXOW_DAO_TREASURY_GOVERNANCE', treasuryGovernance)
  need('NEXOW_DAO_BOUNTY_GOVERNANCE', bountyGovernance)
  need('NEXOW_DAO_FEE_PAYER_SECRET', feePayerSecret, false)
  need('NEXOW_DAO_MINT_AUTHORITY_SECRET', mintAuthoritySecret, false)
  if (readOff(read('NEXOW_DAO_ENABLED'))) missing.push('NEXOW_DAO_ENABLED=off')
  // A Worker cannot reach Solana's public RPCs at all (they 403 every request that
  // carries Cloudflare's CF-Worker header — see server/utils/solana.ts). Rather than
  // run a DAO whose every chain read fails, report it as not configured.
  if (inWorkersRuntime() && isPublicSolanaRpc(solana.rpcUrl)) missing.push('NEXOW_SOLANA_RPC_URL')

  const origin = (read('NEXOW_DAO_PUBLIC_ORIGIN') || runtimeOrigin() || 'https://x.nexow.ai').replace(/\/+$/, '')

  return {
    enabled: missing.length === 0,
    missing,
    solana,
    programId: GOVERNANCE_PROGRAM_ID,
    realm,
    communityMint,
    councilMint,
    treasuryGovernance,
    bountyGovernance,
    councilWallets,
    feePayerSecret,
    mintAuthoritySecret,
    origin,
    devnetWeights: solana.cluster === 'devnet' ? parseDevnetWeights(read('NEXOW_DAO_DEVNET_WEIGHTS')) : null,
    nxwMint: isSolanaAddress(addr('NEXOW_NXW_MINT')) ? addr('NEXOW_NXW_MINT') : ''
  }
}

/** Cloudflare's documented runtime marker (deployed or `wrangler dev`). The same check
 *  as widgetApps/engine.ts's onCloudflareWorkers, kept local so the DAO doesn't import
 *  the widget-app engines. */
function inWorkersRuntime(): boolean {
  return (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent === 'Cloudflare-Workers'
}

function readOff(value: string | undefined): boolean {
  return ['0', 'false', 'no', 'off'].includes((value || '').trim().toLowerCase())
}

/** The settings, or a 503 when the DAO is not configured on this deployment. */
export function requireDao(event: H3Event): DaoSettings {
  const settings = daoSettings(event)
  if (!settings.enabled) {
    throw createError({ statusCode: 503, statusMessage: 'dao_not_configured' })
  }
  return settings
}
