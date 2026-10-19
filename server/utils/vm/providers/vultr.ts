// Vultr VmProvider: Windows (licensed os_id, license bundled in the plan price) plus
// Ubuntu and Kali (operator-uploaded ISO). The desktop is reached through Vultr's own kvm
// console page, embedded in a sandboxed iframe (VmConsole kind 'iframe'); the kvm URL
// rotates, so it is fetched fresh each time and never cached.
//
// API: https://api.vultr.com/v2 (bearer). A stopped instance still bills, so hibernate =
// snapshot + delete, resume = create from snapshot_id.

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
import { VmProviderError } from '~/widgets/vm/types'
import { vmComputeCentsPerHour, SNAPSHOT_CENTS_PER_GB_MONTH, sizeInfo } from '~/widgets/vm/catalog'
import type { VultrConfig } from '../config'
import { vmApi, vmHttpError, type VmFetchLike } from '../http'

const BASE = 'https://api.vultr.com/v2'

interface VultrInstance {
  id?: string
  main_ip?: string
  status?: string // pending | active | ...
  power_status?: string // running | stopped
  server_status?: string // none | locked | installingbooting | ok
  kvm?: string
}

export function vultrProvider(cfg: VultrConfig, fetchImpl?: VmFetchLike): VmProvider {
  function requireToken(): string {
    if (!cfg.token) throw new VmProviderError('Vultr is not configured (set NEXOW_VULTR_TOKEN)')
    return cfg.token
  }

  async function call(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
    return vmApi({ fetch: fetchImpl, provider: 'Vultr', method, url: `${BASE}${path}`, token: requireToken(), body })
  }

  async function getInstance(id: string) {
    const r = await call('GET', `/instances/${encodeURIComponent(id)}`)
    if (r.status === 404) return { gone: true as const, instance: null }
    if (r.status !== 200) throw vmHttpError('Vultr', r, 'could not read instance')
    return { gone: false as const, instance: (r.json as { instance?: VultrInstance }).instance ?? null }
  }

  function osFields(os: VmOs, fromSnapshot?: string | null): Record<string, string> {
    if (fromSnapshot) return { snapshot_id: fromSnapshot }
    if (os === 'windows') return { os_id: cfg.windowsOsId }
    if (os === 'ubuntu') return { os_id: cfg.ubuntuOsId }
    // Kali: boot the operator-uploaded ISO.
    if (!cfg.kaliIsoId) throw new VmProviderError('Vultr Kali requires an uploaded ISO (set NEXOW_VULTR_KALI_ISO_ID)')
    return { iso_id: cfg.kaliIsoId }
  }

  return {
    id: 'vultr',

    supports() {
      return true // windows, ubuntu, kali (ISO)
    },

    async create(opts: VmCreateOpts): Promise<VmRef> {
      const r = await call('POST', '/instances', {
        region: opts.region || cfg.region,
        plan: cfg.plans[opts.size],
        label: (opts.label || `nexow-pc-${Date.now()}`).slice(0, 255),
        hostname: 'nexow-pc',
        enable_ipv6: false,
        ...osFields(opts.os, opts.fromSnapshot)
      })
      if (r.status !== 202 && r.status !== 201 && r.status !== 200) throw vmHttpError('Vultr', r, 'could not create instance')
      const inst = (r.json as { instance?: VultrInstance }).instance
      if (!inst?.id) throw new VmProviderError('Vultr create returned no instance id')
      return { providerId: 'vultr', serverId: inst.id, ipv4: inst.main_ip || null }
    },

    async status(ref: VmRef): Promise<VmProviderStatus> {
      const { gone, instance } = await getInstance(ref.serverId)
      if (gone) return 'gone'
      if (!instance) return 'provisioning'
      if (instance.status !== 'active' || instance.server_status === 'installingbooting') return 'provisioning'
      return instance.power_status === 'running' ? 'running' : 'off'
    },

    async console(ref: VmRef): Promise<VmConsole> {
      const { gone, instance } = await getInstance(ref.serverId)
      if (gone || !instance) throw new VmProviderError('Vultr instance is gone')
      if (!instance.kvm) throw new VmProviderError('Vultr console (kvm) not ready yet')
      return { kind: 'iframe', url: instance.kvm }
    },

    async powerOff(ref: VmRef): Promise<void> {
      const r = await call('POST', `/instances/${encodeURIComponent(ref.serverId)}/halt`)
      if (r.status !== 204 && r.status !== 200) throw vmHttpError('Vultr', r, 'could not halt instance')
    },

    async powerOn(ref: VmRef): Promise<void> {
      const r = await call('POST', `/instances/${encodeURIComponent(ref.serverId)}/start`)
      if (r.status !== 204 && r.status !== 200) throw vmHttpError('Vultr', r, 'could not start instance')
    },

    async snapshot(ref: VmRef): Promise<VmSnapshotResult> {
      const r = await call('POST', '/snapshots', { instance_id: ref.serverId, description: `nexow-pc-${ref.serverId}` })
      if (r.status !== 201 && r.status !== 202 && r.status !== 200) throw vmHttpError('Vultr', r, 'could not snapshot')
      const snap = (r.json as { snapshot?: { id?: string; size?: number } }).snapshot
      if (!snap?.id) throw new VmProviderError('Vultr snapshot returned no id')
      // Vultr reports size in bytes once ready; fall back to the plan disk estimate.
      const sizeGb = snap.size && snap.size > 0 ? Math.ceil(snap.size / 1_000_000_000) : 0
      return { snapshotId: snap.id, sizeGb }
    },

    async deleteServer(ref: VmRef): Promise<void> {
      const r = await call('DELETE', `/instances/${encodeURIComponent(ref.serverId)}`)
      if (r.status !== 204 && r.status !== 200 && r.status !== 404) throw vmHttpError('Vultr', r, 'could not delete instance')
    },

    async deleteSnapshot(snapshotId: string): Promise<void> {
      const r = await call('DELETE', `/snapshots/${encodeURIComponent(snapshotId)}`)
      if (r.status !== 204 && r.status !== 200 && r.status !== 404) throw vmHttpError('Vultr', r, 'could not delete snapshot')
    },

    priceCentsPerHour(size: VmSize, os: VmOs): number {
      return vmComputeCentsPerHour('vultr', size, os)
    },

    snapshotCentsPerGbMonth(): number {
      return SNAPSHOT_CENTS_PER_GB_MONTH.vultr
    }
  }
}

/** Fallback snapshot size (GB) when a provider cannot report it yet — the plan disk. */
export function diskGbForSize(size: VmSize): number {
  return sizeInfo(size).diskGb
}
