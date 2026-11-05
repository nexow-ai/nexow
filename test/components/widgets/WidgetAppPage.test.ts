import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import WidgetAppPage from '~/pages/widget-app/[id]/index.vue'

const state = vi.hoisted(() => ({ token: 'browser-session', api: vi.fn(), openAuth: vi.fn(), register: vi.fn() }))
const browserSession = ref<{ access_token: string } | null>({ access_token: 'browser-session' })
mockNuxtImport('useSupabaseClient', () => () => ({ auth: { getSession: async () => ({ data: { session: state.token ? { access_token: state.token } : null } }) } }))
mockNuxtImport('useSupabaseSession', () => () => browserSession)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'owner-1' }))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: state.openAuth }))
mockNuxtImport('useI18n', () => () => ({ locale: ref('en') }))
vi.mock('~/widgets/pwa/register', () => ({ registerWidgetApp: state.register }))
let wrapper: VueWrapper | undefined
async function mount() {
  wrapper = await mountSuspended(WidgetAppPage, {
    route: '/widget-app/widget-123/',
    global: { stubs: { WidgetsRuntime: { props: ['widgetId'], template: '<div data-runtime>{{widgetId}}</div>' } } },
  })
  await flushPromises()
  return wrapper
}
beforeEach(() => {
  state.token = 'browser-session'
  browserSession.value = { access_token: 'browser-session' }
  state.register.mockResolvedValue(undefined)
  state.api.mockReset().mockResolvedValue({ id: 'widget-123', title: 'My chart', versionId: 'v1', code: 'render()', state: {}, storeItems: [] })
  vi.stubGlobal('$fetch', state.api)
  vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList)
})
afterEach(() => { wrapper?.unmount(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
describe('individual widget app', () => {
  it('asks for a browser login without requesting private widget data when signed out', async () => {
    state.token = ''
    browserSession.value = null
    const page = await mount()
    expect(page.text()).toContain('Sign in')
    expect(state.api).not.toHaveBeenCalled()
    expect(page.find('[data-runtime]').exists()).toBe(false)
  })
  it('shows the widget installation page and only offers a prompt after the browser event', async () => {
    const page = await mount()
    expect(page.text()).toContain('My chart')
    expect(page.text()).toContain('Add to Home Screen')
    expect(page.find('[data-runtime]').exists()).toBe(false)
    const event = new Event('beforeinstallprompt', { cancelable: true })
    Object.assign(event, { prompt: vi.fn().mockResolvedValue(undefined), userChoice: Promise.resolve({ outcome: 'accepted' }) })
    window.dispatchEvent(event)
    await flushPromises()
    const button = page.findAll('button').find(b => b.text() === 'Install')!
    expect(button).toBeDefined()
    await button.trigger('click')
    await flushPromises()
    expect(page.text()).toContain('Installation requested')
  })
  it('runs only the requested widget when opened standalone', async () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList)
    const page = await mount()
    expect(page.find('[data-runtime]').text()).toBe('widget-123')
    expect(page.text()).not.toContain('Add to Home Screen')
  })
  it('removes the private runtime when its session ends', async () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList)
    const page = await mount()
    expect(page.find('[data-runtime]').exists()).toBe(true)
    state.token = ''
    browserSession.value = null
    await flushPromises()
    expect(page.find('[data-runtime]').exists()).toBe(false)
    expect(page.text()).toContain('Sign in')
  })
  it('shows an explicit offline state without promising offline runtime access', async () => {
    const page = await mount()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    await flushPromises()
    expect(page.text()).toContain('You’re offline')
    expect(page.find('[data-runtime]').exists()).toBe(false)
  })
  it('shows an unavailable state for access denied and deleted widgets', async () => {
    state.api.mockRejectedValue({ statusCode: 404 })
    const page = await mount()
    expect(page.text()).toContain('Widget unavailable')
    expect(page.find('[data-runtime]').exists()).toBe(false)
  })
})
