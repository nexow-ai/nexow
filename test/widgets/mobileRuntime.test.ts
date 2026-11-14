// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { installMobileRuntime, type MobileRuntimeHost } from '~/widgets/mobileRuntime'

function fixture() {
  const document = { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  const host: MobileRuntimeHost = { document: document as unknown as Document }
  const ports = { probe: vi.fn(async () => ({ rendered: true, domNodes: 12 })),
    pause: vi.fn(), resume: vi.fn(), session: vi.fn() }
  return { host, ports }
}
describe('mobile host recovery', () => {
  it('rotates session before resuming existing subscriptions and checking the sandbox', async () => {
    const { host, ports } = fixture()
    installMobileRuntime(host, ports)
    expect(await host.__nexowMobileHost!.check('fresh')).toBe(true)
    expect(ports.session).toHaveBeenCalledWith('fresh')
    expect(ports.session.mock.invocationCallOrder[0]).toBeLessThan(ports.resume.mock.invocationCallOrder[0]!)
    expect(ports.resume.mock.invocationCallOrder[0]).toBeLessThan(ports.probe.mock.invocationCallOrder[0]!)
  })
  it('a responsive but blank sandbox is unhealthy', async () => {
    const { host, ports } = fixture()
    ports.probe.mockResolvedValue({ rendered: false, domNodes: 50 })
    installMobileRuntime(host, ports)
    expect(await host.__nexowMobileHost!.check(null)).toBe(false)
  })
  it('coalesces probes and removes host state and listeners on teardown', async () => {
    const { host, ports } = fixture()
    let settle!: (v: { rendered: boolean; domNodes: number }) => void
    ports.probe.mockImplementation(() => new Promise(resolve => { settle = resolve }))
    const dispose = installMobileRuntime(host, ports)
    const api = host.__nexowMobileHost!
    const a = api.check('a')
    const b = api.check('b')
    expect(a).toBe(b)
    expect(ports.resume).toHaveBeenCalledTimes(1)
    dispose()
    settle({ rendered: true, domNodes: 12 })
    expect(await a).toBe(false)
    expect(host.__nexowMobileHost).toBeUndefined()
    expect(host.document.removeEventListener).toHaveBeenCalledTimes(1)
    expect(await api.check(null)).toBe(false)
  })
})
