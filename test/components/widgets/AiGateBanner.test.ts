// The gate shown when widget AI cannot run yet. It is a fork in the road, and the
// second branch DEPENDS ON WHO IS LOOKING:
//
//   * signed out → "sign in", because platform credits need an account
//   * signed in  → "use platform AI", because the account already has credits and
//     the only thing missing is the mode switch
//
// Showing a signed-in user a sign-in button is a dead end, and showing a
// signed-out user a "use platform AI" button is a button that cannot work. The
// private-key branch is always available because it needs neither.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AiGateBanner from '~/components/widgets/AiGateBanner.vue'

interface GateState {
  authed: Ref<boolean>
  modalOpen: Ref<boolean>
  setMode: ReturnType<typeof vi.fn>
  openAuth: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: { setMode: vi.fn(), openAuth: vi.fn() } as unknown as GateState
}))
state.authed = ref(false)
// `open` as well as `openAuth`: initAiProviderPrompt watches authModal.open, and a
// mock without it makes that watcher throw on every flush — eight unhandled
// rejections that fail the RUN while every assertion here still passes.
state.modalOpen = ref(false)

mockNuxtImport('useApiKey', () => () => ({ setMode: state.setMode }))
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: state.authed }))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: state.openAuth, open: state.modalOpen }))

beforeEach(() => {
  state.authed.value = false
  vi.clearAllMocks()
})

const mount = (attrs: Record<string, unknown> = {}) =>
  mountSuspended(AiGateBanner, {
    attrs,
    global: { stubs: { WidgetsAnthropicKeyModal: true } }
  })

const button = (w: Awaited<ReturnType<typeof mount>>, label: string) =>
  w.findAll('button').find(b => b.text().includes(label))

describe('AiGateBanner', () => {
  it('explains that a choice has to be made before anything generates', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Set up AI to generate')
    expect(wrapper.text()).toContain('Choose how you want to power widget generation.')
  })

  describe('the private-key branch', () => {
    // It needs no account, so it is offered whatever the auth state.
    it.each([true, false])('is offered when signed in is %s', async (authed) => {
      state.authed.value = authed
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Add your Anthropic API key')
      expect(button(wrapper, 'Add API key')).toBeDefined()
    })

    // The privacy claim is the reason someone picks this branch.
    it('says the key stays in the browser', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('nothing is sent to our servers')
    })

    it('opens the key dialog', async () => {
      const wrapper = await mount()
      await button(wrapper, 'Add API key')!.trigger('click')

      expect(wrapper.findComponent({ name: 'WidgetsAnthropicKeyModal' }).props('open')).toBe(true)
    })

    it('keeps the dialog closed until asked', async () => {
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'WidgetsAnthropicKeyModal' }).props('open')).toBe(false)
    })
  })

  describe('the second branch, signed out', () => {
    // Platform credits belong to an account; without one there is nothing to
    // switch to.
    it('offers to sign in rather than to switch mode', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Sign in to Nexow')
      expect(wrapper.text()).toContain('Use free platform AI credits')
      expect(button(wrapper, 'Use Nexow AI')).toBeUndefined()
    })

    it('opens the auth modal', async () => {
      const wrapper = await mount()
      await button(wrapper, 'Sign in / Sign up')!.trigger('click')

      expect(state.openAuth).toHaveBeenCalledWith('email')
      expect(state.setMode).not.toHaveBeenCalled()
    })
  })

  describe('the second branch, signed in', () => {
    beforeEach(() => {
      state.authed.value = true
    })

    // The account already has credits; a sign-in button here is a dead end.
    it('offers the mode switch rather than a sign-in', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Use platform AI')
      expect(wrapper.text()).toContain("Switch to Nexow's free credits")
      expect(button(wrapper, 'Sign in / Sign up')).toBeUndefined()
    })

    it('switches to platform mode', async () => {
      const wrapper = await mount()
      await button(wrapper, 'Use Nexow AI')!.trigger('click')

      expect(state.setMode).toHaveBeenCalledWith('platform')
      expect(state.openAuth).not.toHaveBeenCalled()
    })

    // The two branches are alternatives, not steps — the divider says so.
    it('presents the two branches as alternatives', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('or')
      expect(wrapper.findAll('.gen-nudge-option')).toHaveLength(2)
    })
  })

  // It is placed by two different hosts (the prompt panel and the chat), so the
  // layout classes have to reach the root rather than being swallowed.
  it('passes the host\'s layout classes through to its root', async () => {
    const wrapper = await mount({ class: 'mt-4 w-full' })

    expect(wrapper.classes()).toContain('mt-4')
    expect(wrapper.classes()).toContain('w-full')
  })
})
