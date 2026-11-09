import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import WidgetInstallPage from '~/pages/widget-install.vue'
import type { WidgetInstallHandoff } from '~/widgets/pwa/installEntry'

const state = vi.hoisted(() => ({
  session: null as null | { access_token: string },
  handoff: vi.fn(),
  register: vi.fn(),
  api: vi.fn()
}))

mockNuxtImport('useSupabaseClient', () => () => ({
  auth: { getSession: async () => ({ data: { session: state.session } }) }
}))
vi.mock('~/widgets/pwa/installEntry', () => ({ widgetInstallHandoff: state.handoff }))
vi.mock('~/widgets/pwa/register', () => ({ registerWidgetApp: state.register }))

let replace: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  state.session = { access_token: 'token' }
  state.handoff.mockReset()
  state.register.mockReset().mockResolvedValue(undefined)
  state.api.mockReset().mockResolvedValue({ ticket: 'T'.repeat(43), expiresAt: 'later' })
  vi.stubGlobal('$fetch', state.api)
  replace = vi.spyOn(window.location, 'replace').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  replace.mockRestore()
})

async function mount(url: string) {
  window.history.replaceState({}, '', url)
  const page = await mountSuspended(WidgetInstallPage, { route: url })
  await flushPromises()
  return page
}

describe('/widget-install', () => {
  it('on the main host, leaves for where the handoff says, with a same-device ticket for this widget', async () => {
    state.handoff.mockImplementation(async (id: string, context: WidgetInstallHandoff) => {
      expect(await context.signedIn()).toBe(true)
      expect(await context.mintTicket(id)).toBe('T'.repeat(43))
      return 'https://apps.nexow.ai/widget-app/widget-123/?install=1#t=x'
    })
    await mount('/widget-install#widget=widget-123')
    expect(state.handoff).toHaveBeenCalledWith('widget-123', expect.objectContaining({ hash: '#widget=widget-123' }))
    expect(state.api).toHaveBeenCalledWith('/api/widget-app/tickets', { method: 'POST', body: { widgetId: 'widget-123', kind: 'same-device' } })
    expect(replace).toHaveBeenCalledWith('https://apps.nexow.ai/widget-app/widget-123/?install=1#t=x')
    expect(state.register).not.toHaveBeenCalled()
  })

  it('reports a signed-out browser as signed out', async () => {
    state.session = null
    let signedIn: boolean | undefined
    state.handoff.mockImplementation(async (_id: string, context: WidgetInstallHandoff) => {
      signedIn = await context.signedIn()
      return 'https://apps.nexow.ai/widget-install#widget=widget-123'
    })
    await mount('/widget-install#widget=widget-123')
    expect(signedIn).toBe(false)
    expect(replace).toHaveBeenCalledWith('https://apps.nexow.ai/widget-install#widget=widget-123')
  })

  it('on the apps host, readies the app worker and opens the install page with the rest of the fragment', async () => {
    state.handoff.mockResolvedValue(null)
    await mount('/widget-install#widget=widget-123&t=abc&c=1')
    expect(state.register).toHaveBeenCalledWith('widget-123')
    expect(replace).toHaveBeenCalledWith('/widget-app/widget-123/?install=1#t=abc&c=1')
  })

  it('reads the older ?widget= link too', async () => {
    state.handoff.mockResolvedValue(null)
    await mount('/widget-install?widget=widget-123')
    expect(state.handoff).toHaveBeenCalledWith('widget-123', expect.anything())
  })
})
