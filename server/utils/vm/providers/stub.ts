// An in-memory VmProvider for tests and local demos. Deterministic, no network: it tracks
// a tiny machine state map so the service state machine (launch → run → hibernate →
// resume → remove) can be exercised end to end without a real provider. A VM backed by
// the stub renders a built-in demo panel in PcEmbed (console kind 'iframe', about:blank).

import type {
  VmProvider,
  VmRef,
  VmConsole,
  VmCreateOpts,
  VmProviderStatus,
  VmSize,
  VmOs,
  VmSnapshotResult
} from '~/widgets/vm/types'
import { vmComputeCentsPerHour, SNAPSHOT_CENTS_PER_GB_MONTH, sizeInfo } from '~/widgets/vm/catalog'

interface StubMachine {
  id: string
  os: VmOs
  size: VmSize
  power: 'running' | 'off'
}

export interface StubProvider extends VmProvider {
  /** Test introspection. */
  readonly machines: Map<string, StubMachine>
  readonly snapshots: Map<string, { sizeGb: number }>
}

export function stubProvider(): StubProvider {
  const machines = new Map<string, StubMachine>()
  const snapshots = new Map<string, { sizeGb: number }>()
  let seq = 0

  const p: StubProvider = {
    id: 'hetzner', // identity is irrelevant for the stub; service passes it through
    machines,
    snapshots,

    supports() {
      return true
    },

    async create(opts: VmCreateOpts): Promise<VmRef> {
      const id = `stub-${++seq}`
      machines.set(id, { id, os: opts.os, size: opts.size, power: 'running' })
      if (opts.fromSnapshot) snapshots.delete(opts.fromSnapshot) // restore consumes nothing, but mark used
      return { providerId: 'hetzner', serverId: id, ipv4: '203.0.113.' + seq }
    },

    async status(ref: VmRef): Promise<VmProviderStatus> {
      const m = machines.get(ref.serverId)
      if (!m) return 'gone'
      return m.power === 'running' ? 'running' : 'off'
    },

    async console(ref: VmRef): Promise<VmConsole> {
      if (!machines.has(ref.serverId)) throw new Error('stub: no such machine')
      return { kind: 'iframe', url: 'about:blank' }
    },

    async powerOff(ref: VmRef): Promise<void> {
      const m = machines.get(ref.serverId)
      if (m) m.power = 'off'
    },

    async powerOn(ref: VmRef): Promise<void> {
      const m = machines.get(ref.serverId)
      if (m) m.power = 'running'
    },

    async snapshot(ref: VmRef): Promise<VmSnapshotResult> {
      const m = machines.get(ref.serverId)
      const sizeGb = m ? sizeInfo(m.size).diskGb : 10
      const snapshotId = `snap-${ref.serverId}-${++seq}`
      snapshots.set(snapshotId, { sizeGb })
      return { snapshotId, sizeGb }
    },

    async deleteServer(ref: VmRef): Promise<void> {
      machines.delete(ref.serverId)
    },

    async deleteSnapshot(snapshotId: string): Promise<void> {
      snapshots.delete(snapshotId)
    },

    priceCentsPerHour(size: VmSize, os: VmOs): number {
      return vmComputeCentsPerHour('hetzner', size, os)
    },

    snapshotCentsPerGbMonth(): number {
      return SNAPSHOT_CENTS_PER_GB_MONTH.hetzner
    }
  }
  return p
}
