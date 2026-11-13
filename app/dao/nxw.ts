// NXW — the DAO's token, minted 1:1 for USDC (nexow-web's tokenomics: a 10M open
// mint at 1 USDC; a further 10M utility pool, minted and burned for goods & services,
// is not part of this). Constants and the pure maths the minting panel and the server
// share.

export const NXW_DECIMALS = 6
/** USDC per NXW. */
export const NXW_PRICE_USDC = 1
/** The open mint's hard cap, in whole NXW. */
export const NXW_OPEN_MINT_CAP = 10_000_000
/** Largest single mint, in whole NXW (keeps one wallet from draining the cap at once). */
export const NXW_MAX_PER_MINT = 10_000
/** What the devnet faucet hands out, in whole test USDC. */
export const NXW_FAUCET_USDC = 100

export interface NxwMintEvent {
  signature: string
  /** ms since epoch */
  t: number
  /** whole NXW (may be fractional) */
  amount: number
  wallet: string | null
}

/**
 * The supply over time, from the mints the chain still lists and the supply now:
 * walking BACK from today's supply means a history that was cut short (only the latest
 * mints are read) still ends on the true number — its first point is simply the supply
 * as it stood before the oldest mint we have. Ascending; one point per mint plus "now".
 */
export function supplyHistory(events: NxwMintEvent[], supplyNow: number, now = Date.now()): { t: number; value: number }[] {
  const sorted = [...events].sort((a, b) => a.t - b.t)
  const points: { t: number; value: number }[] = []
  let after = supplyNow
  for (let i = sorted.length - 1; i >= 0; i--) {
    points.unshift({ t: sorted[i]!.t, value: round(after) })
    after -= sorted[i]!.amount
  }
  if (sorted.length) points.unshift({ t: sorted[0]!.t - 1, value: round(Math.max(0, after)) })
  points.push({ t: Math.max(now, points[points.length - 1]?.t ?? now), value: round(supplyNow) })
  return points
}

function round(v: number): number {
  return Math.round(v * 1e6) / 1e6
}

/** Whole NXW → base units (bigint, no float drift). */
export function nxwUnits(amount: number): bigint {
  return BigInt(Math.round(amount * 10 ** NXW_DECIMALS))
}
