// How many PCs an account may run (not removed) at once, by tier. Launching a PC
// provisions a real paid machine, so unlike the cosmetic appearance tiers this is a
// genuine cost control — enforced server-side at launch (server/utils/vm/routeContext.ts)
// and re-clamped by the meter sweep when a plan lapses. The free tier gets one small PC
// because every account starts with the 100k signup credits; paid tiers raise the ceiling.
//
// Pure + DOM-free so server/utils can import it, same contract as webEmbedTiers.

import type { AppearanceTier } from './entitlements'
import type { VmSize } from '~/widgets/vm/types'

/** Max concurrent (non-removed) PCs per tier. */
export const CONCURRENT_VMS_BY_TIER = {
  free: 1,
  supporter: 3,
  sponsor: 10
} as const satisfies Record<AppearanceTier, number>

/** Largest VM size a tier may launch (free is capped to 'small' to bound the hourly burn). */
export const MAX_VM_SIZE_BY_TIER = {
  free: 'small',
  supporter: 'large',
  sponsor: 'large'
} as const satisfies Record<AppearanceTier, VmSize>

export function maxConcurrentVms(tier: AppearanceTier): number {
  return CONCURRENT_VMS_BY_TIER[tier]
}

const SIZE_RANK: Record<VmSize, number> = { small: 0, medium: 1, large: 2 }

/** True when `tier` may launch a VM of `size`. */
export function vmSizeAllowed(tier: AppearanceTier, size: VmSize): boolean {
  return SIZE_RANK[size] <= SIZE_RANK[MAX_VM_SIZE_BY_TIER[tier]]
}
