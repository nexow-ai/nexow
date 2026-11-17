// Shared, DOM-free vocabulary for the "Insert PC" feature: a PC widget is backed by a
// cloud VM provisioned through a VmProvider. These types are imported by both the client
// (picker, PcEmbed, useVirtualMachines) and the server (providers, service, meter), so
// they carry no Node/DOM/runtime dependencies.

export type VmOs = 'windows' | 'ubuntu' | 'kali'
export type VmSize = 'small' | 'medium' | 'large'
export type VmProviderId = 'hetzner' | 'vultr'
export type VmSuspendMode = 'hibernate' | 'keep_alive'

/** The DB row's lifecycle states (mirrors the status CHECK in migration 0171). */
export type VmStatus =
  | 'provisioning'
  | 'running'
  | 'stopping'
  | 'off'
  | 'starting'
  | 'removing'
  | 'removed'
  | 'error'

/** What the provider reports about a machine right now (coarser than VmStatus). */
export type VmProviderStatus = 'provisioning' | 'running' | 'off' | 'gone'

/** A handle to a provider-side machine. serverId is the provider's instance id. */
export interface VmRef {
  providerId: VmProviderId
  serverId: string
  ipv4?: string | null
}

/**
 * How the browser reaches the desktop. Two render paths, chosen per provider:
 *  - 'vnc'    → a raw RFB-over-WebSocket the browser drives with noVNC (Hetzner's
 *               request_console gives a 1-minute wss_url + password).
 *  - 'iframe' → a provider-hosted console page embedded in a sandboxed iframe (Vultr's
 *               kvm URL, which is its own noVNC page and "changes periodically").
 * The token/URL is always short-lived and minted server-side; the provider API token
 * never reaches the browser.
 */
export type VmConsole =
  | { kind: 'vnc'; wssUrl: string; password: string }
  | { kind: 'iframe'; url: string }

export interface VmCredentials {
  username: string
  password: string
}

/** Linux username rule shared by the picker and the server. */
export const VM_USERNAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/
export const VM_PASSWORD_MIN = 8
export const VM_PASSWORD_MAX = 128

export interface VmCreateOpts {
  os: VmOs
  size: VmSize
  region: string
  /** Restore from this snapshot id instead of a fresh OS image (resume from hibernate). */
  fromSnapshot?: string | null
  /** Linux login the user chose in the picker (fresh builds only; a snapshot keeps its disk). */
  credentials?: VmCredentials
  /** Human label stamped on the provider resource (e.g. "nexow-pc-<vmKey>"). */
  label?: string
}

export interface VmSnapshotResult {
  snapshotId: string
  sizeGb: number
}

/**
 * A cloud VM backend. Implementations wrap one provider's REST API; the service layer
 * (server/utils/vm/service.ts) is the only caller and owns the DB state machine. Every
 * method is expected to throw a VmProviderError on failure so the service can record it.
 */
export interface VmProvider {
  readonly id: VmProviderId
  /** Whether this provider can launch the given OS (drives pickProvider). */
  supports(os: VmOs): boolean
  create(opts: VmCreateOpts): Promise<VmRef>
  status(ref: VmRef): Promise<VmProviderStatus>
  console(ref: VmRef): Promise<VmConsole>
  powerOff(ref: VmRef): Promise<void>
  /** Boot an existing powered-off server (keep_alive resume). */
  powerOn(ref: VmRef): Promise<void>
  snapshot(ref: VmRef): Promise<VmSnapshotResult>
  deleteServer(ref: VmRef): Promise<void>
  deleteSnapshot(snapshotId: string): Promise<void>
  /** Integer-ish cents/hour billed (compute + any OS license). Drives the meter. */
  priceCentsPerHour(size: VmSize, os: VmOs): number
  /** Cents per GB-month for a stored snapshot (the hibernated idle rate). */
  snapshotCentsPerGbMonth(): number
}

/** A provider operation failed. `retryable` tells the service whether a sweep retry is
 *  worthwhile (a transient 5xx/timeout) vs a terminal error (bad request, gone). */
export class VmProviderError extends Error {
  readonly retryable: boolean
  readonly status?: number
  constructor(message: string, opts: { retryable?: boolean; status?: number } = {}) {
    super(message)
    this.name = 'VmProviderError'
    this.retryable = opts.retryable ?? false
    this.status = opts.status
  }
}
