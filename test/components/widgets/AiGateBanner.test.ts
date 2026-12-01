// The gate shown when AI cannot run yet. It is a fork in the road, and the second
// branch DEPENDS ON WHO IS LOOKING:
//
//   * signed out → "sign in", because Nexow models need an account (credits)
//   * signed in  → "use Nexow AI", which switches the surface back to a Nexow model
//
// The own-key branch is always available because it needs neither: it opens
// Connectors → AI, where the key is added.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AiGateBanner from '~/components/widgets/AiGateBanner.vue'
import { useAiModel } from '~/composables/ai/useAiModel'

const { state } = vi.hoisted(() => ({
  state: { openAuth: vi.fn(), openConnectorsTab: vi.fn() }
}))
const authed = ref(false)

mockNuxtImport('useAuth', () => () => ({ isAuthenticated: authed }))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: state.openAuth, open: ref(false) }))
mockNuxtImport('useVenueConnectorLink', () => () => ({ openVenueConnector: vi.fn(), openConnectorsTab: state.openConnectorsTab }))

beforeEach(() => {
  authed.value = false
  vi.clearAllMocks()
})

const mount = (props: Record<string, unknown> = {}) => mountSuspended(AiGateBanner, { props })
const button = (w: Awaited<ReturnType<typeof mount>>, label: string) => w.findAll('button').find(b => b.text().includes(label))

describe('AiGateBanner', () => {
  it.each([true, false])('offers the own-key branch (signed in: %s) and opens Connectors → AI', async (signedIn) => {
    authed.value = signedIn
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Add your own API key')
    await button(wrapper, 'Open Connectors → AI')!.trigger('click')
    expect(state.openConnectorsTab).toHaveBeenCalledWith('ai')
  })

  it('asks a signed-out user to sign in', async () => {
    const wrapper = await mount()
    await button(wrapper, 'Sign in / Sign up')!.trigger('click')
    expect(state.openAuth).toHaveBeenCalledWith('email')
    expect(button(wrapper, 'Use Nexow AI')).toBeUndefined()
  })

  it('switches the given surface back to a Nexow model and reports it resolved', async () => {
    authed.value = true
    const copilot = useAiModel('copilot')
    copilot.ref.value = 'deepseek:deepseek-chat'
    const wrapper = await mount({ surface: 'copilot' })
    await button(wrapper, 'Use Nexow AI')!.trigger('click')
    expect(copilot.isPlatform.value).toBe(true)
    expect(wrapper.emitted('resolved')).toHaveLength(1)
  })
})
