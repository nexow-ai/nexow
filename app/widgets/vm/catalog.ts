// The OS + size catalog for the Insert PC picker and the single source of truth for VM
// pricing. The client reads it for labels and the "≈ N credits/hr" estimate; the server
// providers read the same rate tables, so an estimate shown in the picker is exactly what
// the meter bills (before any markup).

import type { VmOs, VmSize, VmProviderId } from './types'

export interface VmOsInfo {
  os: VmOs
  /** i18n key under widget.pc.os.* for the display name. */
  labelKey: string
  /** Lucide icon name. */
  icon: string
  /** i18n key for the one-line blurb. */
  blurbKey: string
  /** Which provider serves this OS by default (overridable server-side via env). */
  provider: VmProviderId
}

export const VM_OS_CATALOG: readonly VmOsInfo[] = [
  { os: 'ubuntu', labelKey: 'widget.pc.os.ubuntu', icon: 'i-simple-icons-ubuntu', blurbKey: 'widget.pc.osBlurb.ubuntu', provider: 'hetzner' },
  { os: 'kali', labelKey: 'widget.pc.os.kali', icon: 'i-simple-icons-kalilinux', blurbKey: 'widget.pc.osBlurb.kali', provider: 'hetzner' },
  { os: 'windows', labelKey: 'widget.pc.os.windows', icon: 'i-simple-icons-windows', blurbKey: 'widget.pc.osBlurb.windows', provider: 'vultr' }
] as const

export function osInfo(os: VmOs): VmOsInfo {
  const found = VM_OS_CATALOG.find((o) => o.os === os)
  if (!found) throw new Error(`unknown VM os: ${os}`)
  return found
}

export interface VmSizeInfo {
  size: VmSize
  labelKey: string
  vcpu: number
  ramGb: number
  diskGb: number
}

export const VM_SIZE_CATALOG: readonly VmSizeInfo[] = [
  { size: 'small', labelKey: 'widget.pc.size.small', vcpu: 2, ramGb: 4, diskGb: 40 },
  { size: 'medium', labelKey: 'widget.pc.size.medium', vcpu: 4, ramGb: 8, diskGb: 80 },
  { size: 'large', labelKey: 'widget.pc.size.large', vcpu: 8, ramGb: 16, diskGb: 160 }
] as const

export function sizeInfo(size: VmSize): VmSizeInfo {
  const found = VM_SIZE_CATALOG.find((s) => s.size === size)
  if (!found) throw new Error(`unknown VM size: ${size}`)
  return found
}

// ── Pricing (the single source of truth, read by both client estimates and server rate) ──
// Compute cost in cents/hour per provider+size, rounded conservatively up from the
// providers' published hourly prices (Hetzner CX/CPX in euro-cents; Vultr cloud compute).
// Kept intentionally simple — a coarse table the operator can tune in one place.
export const VM_COMPUTE_CENTS_PER_HOUR: Record<VmProviderId, Record<VmSize, number>> = {
  hetzner: { small: 1, medium: 2, large: 4 },
  vultr: { small: 2, medium: 5, large: 10 }
}

// Windows carries the provider's per-vCPU license, billed on top of compute. Approximated
// per size (the real license scales with vCPU count).
export const WINDOWS_LICENSE_CENTS_PER_HOUR: Record<VmSize, number> = {
  small: 3,
  medium: 6,
  large: 12
}

// Stored-snapshot (hibernated) price in cents per GB-month, per provider.
export const SNAPSHOT_CENTS_PER_GB_MONTH: Record<VmProviderId, number> = {
  hetzner: 2,
  vultr: 5
}

/** Compute + OS-license cents/hour for a provider+size+os. Shared by the provider impls
 *  and the picker estimate so they can never drift. */
export function vmComputeCentsPerHour(provider: VmProviderId, size: VmSize, os: VmOs): number {
  const compute = VM_COMPUTE_CENTS_PER_HOUR[provider][size]
  const license = os === 'windows' ? WINDOWS_LICENSE_CENTS_PER_HOUR[size] : 0
  return compute + license
}
