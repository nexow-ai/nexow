// Hetzner Cloud VmProvider: cheap Ubuntu/Kali Linux VMs. Desktop is streamed over the
// request_console VNC WebSocket (raw RFB → noVNC in the browser). The API token stays
// server-side; only the 1-minute wss_url + password reach the client.
//
// API: https://api.hetzner.cloud/v1 (bearer). Docs: console action returns
// { wss_url, password } valid 1 minute to connect; create_image makes a persistent
// snapshot; a powered-off server still bills, so hibernate = snapshot + delete.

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
import { vmComputeCentsPerHour, SNAPSHOT_CENTS_PER_GB_MONTH } from '~/widgets/vm/catalog'
import type { HetznerConfig } from '../config'
import { vmApi, vmHttpError, type VmFetchLike } from '../http'
import { cloudInitFor } from '../cloudInit'

const BASE = 'https://api.hetzner.cloud/v1'

export function hetznerProvider(cfg: HetznerConfig, fetchImpl?: VmFetchLike): VmProvider {
  function requireToken(): string {
    if (!cfg.token) throw new VmProviderError('Hetzner is not configured (set NEXOW_HETZNER_TOKEN)')
    return cfg.token
  }

  async function call(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
    return vmApi({ fetch: fetchImpl, provider: 'Hetzner', method, url: `${BASE}${path}`, token: requireToken(), body })
  }

  function imageFor(os: VmOs): string {
    if (os === 'ubuntu') return cfg.ubuntuImage
    if (os === 'kali') return cfg.kaliImage || 'debian-12' // + cloud-init installs Kali
    throw new VmProviderError('Hetzner does not provide Windows images; use Vultr for Windows')
  }

  return {
    id: 'hetzner',

    supports(os) {
      return os === 'ubuntu' || os === 'kali'
    },

    async create(opts: VmCreateOpts): Promise<VmRef> {
      const serverType = cfg.types[opts.size]
      // Resume-from-snapshot passes the image id; a fresh build passes the OS image name
      // plus cloud-init that installs the desktop (skipped on restore — disk has it).
      const image = opts.fromSnapshot ? opts.fromSnapshot : imageFor(opts.os)
      const userData = opts.fromSnapshot ? undefined : cloudInitFor(opts.os, opts.credentials) || undefined
      const r = await call('POST', '/servers', {
        name: (opts.label || `nexow-pc-${Date.now()}`).slice(0, 63),
        server_type: serverType,
        image,
        location: opts.region || cfg.location,
        start_after_create: true,
        ...(userData ? { user_data: userData } : {})
      })
      if (r.status !== 201 && r.status !== 200) throw vmHttpError('Hetzner', r, 'could not create server')
      const server = (r.json as { server?: { id?: number; public_net?: { ipv4?: { ip?: string } } } }).server
      if (!server?.id) throw new VmProviderError('Hetzner create returned no server id')
      return { providerId: 'hetzner', serverId: String(server.id), ipv4: server.public_net?.ipv4?.ip ?? null }
    },

    async status(ref: VmRef): Promise<VmProviderStatus> {
      const r = await call('GET', `/servers/${encodeURIComponent(ref.serverId)}`)
      if (r.status === 404) return 'gone'
      if (r.status !== 200) throw vmHttpError('Hetzner', r, 'could not read server')
      const s = (r.json as { server?: { status?: string } }).server?.status
      if (s === 'running') return 'running'
      if (s === 'off' || s === 'stopping') return 'off'
      return 'provisioning'
    },

    async console(ref: VmRef): Promise<VmConsole> {
      const r = await call('POST', `/servers/${encodeURIComponent(ref.serverId)}/actions/request_console`)
      if (r.status !== 201 && r.status !== 200) throw vmHttpError('Hetzner', r, 'could not open console')
      const body = r.json as { wss_url?: string; password?: string }
      if (!body.wss_url || !body.password) throw new VmProviderError('Hetzner console returned no url/password')
      return { kind: 'vnc', wssUrl: body.wss_url, password: body.password }
    },

    async powerOff(ref: VmRef): Promise<void> {
      const r = await call('POST', `/servers/${encodeURIComponent(ref.serverId)}/actions/poweroff`)
      if (r.status !== 201 && r.status !== 200) throw vmHttpError('Hetzner', r, 'could not power off')
    },

    async powerOn(ref: VmRef): Promise<void> {
      const r = await call('POST', `/servers/${encodeURIComponent(ref.serverId)}/actions/poweron`)
      if (r.status !== 201 && r.status !== 200) throw vmHttpError('Hetzner', r, 'could not power on')
    },

    async snapshot(ref: VmRef): Promise<VmSnapshotResult> {
      const r = await call('POST', `/servers/${encodeURIComponent(ref.serverId)}/actions/create_image`, {
        type: 'snapshot',
        description: `nexow-pc-${ref.serverId}`
      })
      if (r.status !== 201 && r.status !== 200) throw vmHttpError('Hetzner', r, 'could not snapshot')
      const image = (r.json as { image?: { id?: number; image_size?: number | null } }).image
      if (!image?.id) throw new VmProviderError('Hetzner snapshot returned no image id')
      return { snapshotId: String(image.id), sizeGb: image.image_size ?? 0 }
    },

    async deleteServer(ref: VmRef): Promise<void> {
      const r = await call('DELETE', `/servers/${encodeURIComponent(ref.serverId)}`)
      if (r.status !== 200 && r.status !== 204 && r.status !== 404) {
        throw vmHttpError('Hetzner', r, 'could not delete server')
      }
    },

    async deleteSnapshot(snapshotId: string): Promise<void> {
      const r = await call('DELETE', `/images/${encodeURIComponent(snapshotId)}`)
      if (r.status !== 200 && r.status !== 204 && r.status !== 404) {
        throw vmHttpError('Hetzner', r, 'could not delete snapshot')
      }
    },

    priceCentsPerHour(size: VmSize, os: VmOs): number {
      return vmComputeCentsPerHour('hetzner', size, os)
    },

    snapshotCentsPerGbMonth(): number {
      return SNAPSHOT_CENTS_PER_GB_MONTH.hetzner
    }
  }
}
