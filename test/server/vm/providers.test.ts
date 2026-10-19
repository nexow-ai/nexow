// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { hetznerProvider } from '../../../server/utils/vm/providers/hetzner'
import { vultrProvider } from '../../../server/utils/vm/providers/vultr'
import type { HetznerConfig, VultrConfig } from '../../../server/utils/vm/config'

function mockFetch(responder: (url: string, init: { method?: string; body?: string }) => { status: number; body: unknown }) {
  const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = []
  const fn = vi.fn(async (url: string, init?: Record<string, unknown>) => {
    const method = (init?.method as string) ?? 'GET'
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    calls.push({ url, method, body: (body ?? {}) as Record<string, unknown> })
    const r = responder(url, { method, body: init?.body as string })
    return new Response(JSON.stringify(r.body), { status: r.status })
  })
  return { fn, calls }
}

const HETZNER: HetznerConfig = {
  token: 'tok', location: 'nbg1',
  types: { small: 'cpx11', medium: 'cpx21', large: 'cpx31' },
  ubuntuImage: 'ubuntu-24.04', kaliImage: ''
}
const VULTR: VultrConfig = {
  token: 'tok', region: 'ewr',
  plans: { small: 'vc2-1c-2gb', medium: 'vc2-2c-4gb', large: 'vc2-4c-8gb' },
  windowsOsId: '501', ubuntuOsId: '1743', kaliIsoId: ''
}

describe('hetznerProvider', () => {
  it('creates a fresh Ubuntu server with mapped type, image and cloud-init', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 201, body: { server: { id: 42, public_net: { ipv4: { ip: '1.2.3.4' } } } } }))
    const p = hetznerProvider(HETZNER, fn)
    const ref = await p.create({ os: 'ubuntu', size: 'medium', region: 'nbg1' })
    expect(ref).toEqual({ providerId: 'hetzner', serverId: '42', ipv4: '1.2.3.4' })
    expect(calls[0]!.url).toBe('https://api.hetzner.cloud/v1/servers')
    expect(calls[0]!.body.server_type).toBe('cpx21')
    expect(calls[0]!.body.image).toBe('ubuntu-24.04')
    expect(calls[0]!.body.user_data).toContain('startxfce4')
  })

  it('restores from a snapshot image without cloud-init', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 201, body: { server: { id: 7 } } }))
    await hetznerProvider(HETZNER, fn).create({ os: 'ubuntu', size: 'small', region: 'nbg1', fromSnapshot: '9999' })
    expect(calls[0]!.body.image).toBe('9999')
    expect(calls[0]!.body.user_data).toBeUndefined()
  })

  it('maps console to a vnc target', async () => {
    const { fn } = mockFetch(() => ({ status: 201, body: { wss_url: 'wss://console/x', password: 'pw' } }))
    const c = await hetznerProvider(HETZNER, fn).console({ providerId: 'hetzner', serverId: '42' })
    expect(c).toEqual({ kind: 'vnc', wssUrl: 'wss://console/x', password: 'pw' })
  })

  it('snapshots via create_image and powers on/off at the right paths', async () => {
    const paths: string[] = []
    const { fn } = mockFetch((url) => {
      paths.push(url)
      if (url.endsWith('/create_image')) return { status: 201, body: { image: { id: 123, image_size: 12 } } }
      return { status: 201, body: {} }
    })
    const p = hetznerProvider(HETZNER, fn)
    const ref = { providerId: 'hetzner' as const, serverId: '42' }
    const snap = await p.snapshot(ref)
    expect(snap).toEqual({ snapshotId: '123', sizeGb: 12 })
    await p.powerOff(ref)
    await p.powerOn(ref)
    expect(paths.some((u) => u.endsWith('/actions/create_image'))).toBe(true)
    expect(paths.some((u) => u.endsWith('/actions/poweroff'))).toBe(true)
    expect(paths.some((u) => u.endsWith('/actions/poweron'))).toBe(true)
  })

  it('throws a configured error without a token', async () => {
    const p = hetznerProvider({ ...HETZNER, token: '' })
    await expect(p.create({ os: 'ubuntu', size: 'small', region: 'nbg1' })).rejects.toThrow(/Hetzner is not configured/)
  })

  it('does not support Windows', () => {
    expect(hetznerProvider(HETZNER).supports('windows')).toBe(false)
    expect(hetznerProvider(HETZNER).supports('ubuntu')).toBe(true)
  })
})

describe('vultrProvider', () => {
  it('creates Windows with os_id', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 202, body: { instance: { id: 'i-1', main_ip: '5.6.7.8' } } }))
    const ref = await vultrProvider(VULTR, fn).create({ os: 'windows', size: 'small', region: 'ewr' })
    expect(ref).toEqual({ providerId: 'vultr', serverId: 'i-1', ipv4: '5.6.7.8' })
    expect(calls[0]!.body.os_id).toBe('501')
    expect(calls[0]!.body.plan).toBe('vc2-1c-2gb')
  })

  it('requires an uploaded ISO for Kali', async () => {
    await expect(vultrProvider(VULTR, mockFetch(() => ({ status: 202, body: {} })).fn).create({ os: 'kali', size: 'small', region: 'ewr' }))
      .rejects.toThrow(/Kali requires an uploaded ISO/)
  })

  it('uses snapshot_id on restore', async () => {
    const { fn, calls } = mockFetch(() => ({ status: 202, body: { instance: { id: 'i-2' } } }))
    await vultrProvider(VULTR, fn).create({ os: 'windows', size: 'small', region: 'ewr', fromSnapshot: 'snap-9' })
    expect(calls[0]!.body.snapshot_id).toBe('snap-9')
    expect(calls[0]!.body.os_id).toBeUndefined()
  })

  it('maps console to the kvm iframe url and status to power state', async () => {
    const { fn } = mockFetch(() => ({ status: 200, body: { instance: { status: 'active', power_status: 'running', kvm: 'https://kvm/x' } } }))
    const p = vultrProvider(VULTR, fn)
    expect(await p.status({ providerId: 'vultr', serverId: 'i-1' })).toBe('running')
    expect(await p.console({ providerId: 'vultr', serverId: 'i-1' })).toEqual({ kind: 'iframe', url: 'https://kvm/x' })
  })

  it('reports gone on a 404 status', async () => {
    const { fn } = mockFetch(() => ({ status: 404, body: {} }))
    expect(await vultrProvider(VULTR, fn).status({ providerId: 'vultr', serverId: 'x' })).toBe('gone')
  })
})
