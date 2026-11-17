import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import MobilePage from '~/pages/embed/mobile/[id].vue'
import type { MobileRuntimeHost } from '~/widgets/mobileRuntime'
import type { NativeWidgetLaunch } from '~/widgets/mobileOfflineShell'

const mocks = vi.hoisted(() => ({ load: vi.fn(), modules: vi.fn(), warm: vi.fn(), health: vi.fn(), checkpoint: vi.fn() }))
vi.mock('~/widgets/mobilePersistence/capability', () => ({ hasNativePersistence: () => true }))
vi.mock('~/widgets/mobileModuleCache', () => ({ prepareWidgetModules: mocks.modules }))
vi.mock('~/widgets/mobileOfflineShell', () => ({
  loadNativeWidget: mocks.load, prepareNativeWidgetShell: mocks.warm, setMobileShellState: mocks.health,
  mobileShellHealthPrelude: 'window.__nexowMobileShellStatus={version:1,state:"preparing",startedAt:Date.now()};'
}))

enableAutoUnmount(afterEach)
const host = () => window as unknown as MobileRuntimeHost
const savedLaunch = (offline = false): NativeWidgetLaunch => ({
  offline,
  proof: { ownerId: 'owner-a', widgetId: 'prepared-widget', token: null, allowed: true, onlineAuth: false },
  payload: { id: 'prepared-widget', title: 'Tasks', code: 'export function render(){}', state: { draft: 'retained' }, storeItems: [], persistenceLoaded: true, stateRevision: null, storeRevisions: {} }
})
beforeEach(() => {
  vi.clearAllMocks()
  mocks.load.mockReset().mockResolvedValue(savedLaunch())
  mocks.modules.mockReset().mockResolvedValue({ imports: {}, warning: null })
  mocks.warm.mockReset().mockResolvedValue(undefined)
  mocks.checkpoint.mockReset().mockResolvedValue({ durable: true, status: 'saved' })
  host().__nexowMobileHost = { version: 1, check: async () => true, pause() {}, flush: async () => {}, checkpoint: mocks.checkpoint }
  history.replaceState(null, '', '/embed/mobile/prepared-widget')
})
afterEach(() => { delete host().__nexowMobileHost; history.replaceState(null, '', '/') })

async function mountPage() {
  const page = await mountSuspended(MobilePage, {
    route: '/embed/mobile/prepared-widget',
    global: { stubs: {
      ClientOnly: { template: '<slot />' },
      WidgetsRuntime: { name: 'WidgetsRuntime', emits: ['revealed'], template: '<div data-runtime />' }
    } }
  })
  await flushPromises()
  return page
}
const reveal = async (page: Awaited<ReturnType<typeof mountPage>>) => {
  page.findComponent({ name: 'WidgetsRuntime' }).vm.$emit('revealed')
  await flushPromises()
}

describe('native widget offline shell readiness', () => {
  it('waits for a revealed, durably hydrated runtime before warming late persistence chunks, once per launch', async () => {
    let complete!: () => void
    mocks.warm.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve }))
    const page = await mountPage()
    expect(mocks.load).toHaveBeenCalledWith('prepared-widget')
    expect(mocks.health.mock.calls.map(([state]) => state)).toEqual(['preparing', 'ready'])
    expect(page.text()).toContain('Preparing offline access')
    expect(mocks.checkpoint).not.toHaveBeenCalled()
    expect(mocks.warm).not.toHaveBeenCalled()
    await reveal(page)
    expect(mocks.checkpoint).toHaveBeenCalledTimes(1)
    expect(mocks.warm).toHaveBeenCalledTimes(1)
    expect(mocks.warm).toHaveBeenCalledWith(['en'])
    expect(page.text()).toContain('Preparing offline access')
    await reveal(page)
    expect(mocks.warm).toHaveBeenCalledTimes(1)
    complete(); await flushPromises()
    expect(page.find('[role="status"]').exists()).toBe(false)
    await reveal(page)
    expect(mocks.warm).toHaveBeenCalledTimes(1)
  })

  it('keeps a failed warm visible and permits an explicit retry without pretending the shell is saved', async () => {
    mocks.warm.mockRejectedValueOnce(new Error('Offline cache unavailable'))
    const page = await mountPage()
    await reveal(page)
    expect(page.text()).toContain('Offline access is not ready yet')
    expect(page.text()).toContain('Your saved data is retained')
    expect(page.get('button').text()).toBe('Retry')
    expect(mocks.health).toHaveBeenLastCalledWith('ready')
    await reveal(page)
    expect(mocks.warm).toHaveBeenCalledTimes(1)
    await page.get('button').trigger('click'); await flushPromises()
    expect(mocks.warm).toHaveBeenCalledTimes(2)
    expect(page.find('[role="status"]').exists()).toBe(false)
  })

  it('handles a reveal timeout before persistence loads without warming an incomplete module graph', async () => {
    mocks.checkpoint.mockRejectedValueOnce(new Error('Saved widget data is still loading'))
    const page = await mountPage()
    await reveal(page)
    expect(mocks.warm).not.toHaveBeenCalled()
    expect(page.text()).toContain('Offline access is not ready yet')
    await page.get('button').trigger('click'); await flushPromises()
    expect(mocks.checkpoint).toHaveBeenCalledTimes(2)
    expect(mocks.warm).toHaveBeenCalledTimes(1)
    expect(page.find('[role="status"]').exists()).toBe(false)
  })

  it.each(['error', 'conflict'])('does not promise offline readiness after a %s checkpoint', async status => {
    mocks.checkpoint.mockResolvedValueOnce({ durable: true, status })
    const page = await mountPage()
    await reveal(page)
    expect(mocks.warm).not.toHaveBeenCalled()
    expect(page.text()).toContain('Offline access is not ready yet')
  })

  it('uses an existing offline shell without starting network preparation or checkpoints', async () => {
    mocks.load.mockResolvedValueOnce(savedLaunch(true))
    const page = await mountPage()
    await reveal(page)
    expect(page.text()).toContain('Offline · Your saved data is available')
    expect(mocks.warm).not.toHaveBeenCalled()
    expect(mocks.checkpoint).not.toHaveBeenCalled()
  })

  it('does not update a closed page after its old warm completes', async () => {
    let fail!: (error: Error) => void
    mocks.warm.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { fail = reject }))
    const page = await mountPage()
    await reveal(page)
    page.unmount()
    fail(new Error('late cache failure')); await flushPromises()
    expect(mocks.health.mock.calls.map(([state]) => state)).toEqual(['preparing', 'ready'])
    expect(mocks.warm).toHaveBeenCalledTimes(1)
  })
})
