// The header credit balance and top-up popover. Two behaviours carry weight:
//
//   * IT HIDES ITSELF where credits are not a thing. A BYOK or signed-out user
//     never spends credits, so showing them a balance — especially a zero one —
//     invents a problem they do not have.
//   * A FAILED CHECKOUT MUST NOT LOOK LIKE A CHARGE. The redirect either happens
//     or it doesn't; a silent failure leaves the user unsure whether they paid,
//     and a "billing not configured" 503 is not an error worth alarming them with.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import HeaderCreditsButton from '~/components/header/HeaderCreditsButton.vue'
import { CREDIT_PACKS } from '~/billing/plans'

enableAutoUnmount(afterEach)

interface CreditsState {
  loaded: Ref<boolean>
  available: Ref<number>
  held: Ref<number>
  plan: Ref<string>
  user: Ref<{ sub?: string, id?: string } | null>
  load: ReturnType<typeof vi.fn>
  refresh: ReturnType<typeof vi.fn>
  reset: ReturnType<typeof vi.fn>
}

const { state, notify } = vi.hoisted(() => ({
  notify: vi.fn(),
  state: {
    load: vi.fn(async () => {}),
    refresh: vi.fn(),
    reset: vi.fn()
  } as unknown as CreditsState
}))
state.loaded = ref(true)
state.available = ref(120_000)
state.held = ref(0)
state.plan = ref('free')
state.user = ref<{ sub?: string } | null>({ sub: 'u1' })

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))
mockNuxtImport('useSupabaseUser', () => () => state.user)
vi.mock('~/composables/account/useCredits', () => ({
  useCredits: () => ({
    loaded: state.loaded,
    available: state.available,
    held: state.held,
    plan: state.plan,
    load: state.load,
    refresh: state.refresh,
    reset: state.reset
  })
}))
vi.mock('~/composables/account/useCreditMargin', () => ({ useCreditMargin: () => 1 }))

/** UPopover portals its content; render both slots inline instead. */
const PopoverStub = defineComponent({
  name: 'UPopover',
  props: { open: { type: Boolean, default: false }, content: { type: Object, default: undefined } },
  emits: ['update:open'],
  template: '<div><slot /><slot name="content" /></div>'
})

const post = vi.fn(async (_url: string, _init: unknown): Promise<{ url: string | null }> =>
  ({ url: 'https://checkout.stripe/x' }))

beforeEach(() => {
  state.loaded.value = true
  state.available.value = 120_000
  state.held.value = 0
  state.plan.value = 'free'
  state.user.value = { sub: 'u1' }
  vi.clearAllMocks()
  post.mockResolvedValue({ url: 'https://checkout.stripe/x' })
  vi.stubGlobal('$fetch', post)
  // Checkout success assigns window.location.href; keep that assignment local so
  // happy-dom doesn't queue navigation/console work past the worker teardown
  // (vitest EnvironmentTeardownError: onUserConsoleLog pending).
  vi.stubGlobal('location', { href: 'http://localhost/', assign: vi.fn(), replace: vi.fn() })
})

afterEach(async () => {
  await flushPromises()
  vi.unstubAllGlobals()
})

async function mount() {
  return mountSuspended(HeaderCreditsButton, {
    global: {
      stubs: {
        UPopover: PopoverStub,
        // Keep the upgrade sheet out of this suite — it has its own tests.
        AccountPlansUpgradeModal: true
      }
    }
  })
}

const packButtons = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('button.pack')

describe('HeaderCreditsButton', () => {
  describe('when it shows at all', () => {
    it('shows for a signed-in user once the balance has loaded', async () => {
      const wrapper = await mount()

      expect(wrapper.find('button').exists()).toBe(true)
      expect(wrapper.text()).toContain('Credits')
    })

    // A zero balance rendered before the fetch lands reads as "you have nothing".
    it('waits for the balance rather than showing a placeholder', async () => {
      state.loaded.value = false
      const wrapper = await mount()

      expect(wrapper.find('button').exists()).toBe(false)
    })

    it('shows nothing to a signed-out visitor', async () => {
      state.user.value = null
      const wrapper = await mount()

      expect(wrapper.find('button').exists()).toBe(false)
    })

    it('loads the balance on sign-in and clears it on sign-out', async () => {
      const wrapper = await mount()
      expect(state.load).toHaveBeenCalled()

      state.user.value = null
      await wrapper.vm.$nextTick()
      expect(state.reset).toHaveBeenCalled()
    })
  })

  describe('the balance', () => {
    it('shows the available credits and the plan', async () => {
      state.plan.value = 'supporter'
      const wrapper = await mount()

      expect(wrapper.text()).toContain('120k')
      // `supporter` is the billing key; the tier is named Lite everywhere it shows.
      expect(wrapper.text()).toContain('Lite')
      expect(wrapper.text()).not.toContain('Supporter')
    })

    // The chip is the upgrade path out of a thin balance, so on any tier below the
    // top rung it has to be reachable — not decoration.
    it.each([
      ['free', 'Free'],
      ['supporter', 'Lite']
    ])('makes the %s tier visible and actionable', async (plan, label) => {
      state.plan.value = plan
      const wrapper = await mount()

      const chip = wrapper.find('button.credits-plan')
      expect(chip.text()).toContain(label)
      expect(chip.classes()).toContain(`credits-plan--${plan}`)
      expect(chip.classes()).toContain('credits-plan--action')
      expect(chip.attributes('disabled')).toBeUndefined()
    })

    // Nothing to sell someone already on the top rung.
    it('names Sponsor as Elite and stops offering an upgrade', async () => {
      state.plan.value = 'sponsor'
      const wrapper = await mount()

      const chip = wrapper.find('button.credits-plan')
      expect(chip.text()).toContain('Elite')
      expect(wrapper.text()).not.toContain('Sponsor')
      expect(chip.classes()).not.toContain('credits-plan--action')
      expect(chip.attributes('disabled')).toBeDefined()
    })

    // Held credits are reserved against a run in flight; without saying so the
    // balance looks wrong to anyone doing the arithmetic.
    it('calls out credits reserved against work in flight', async () => {
      state.held.value = 3_000
      const wrapper = await mount()

      expect(wrapper.text()).toContain('3k')
    })

    it('says nothing about reservations when there are none', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('reserved')
    })

    it('names the balance in the button label, for the collapsed header', async () => {
      const wrapper = await mount()

      expect(wrapper.find('button').attributes('aria-label')).toContain('120k')
    })
  })

  describe('running low', () => {
    // The warning is the whole point of putting this in the header: a run that
    // dies mid-generation for lack of credits is a bad way to find out.
    it('turns orange and pings when the balance is running low', async () => {
      state.available.value = 3_000
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Running low')
      expect(wrapper.find('button').classes()).toContain('text-warning')
      expect(wrapper.find('.bg-warning').exists()).toBe(true)
      expect(wrapper.find('.credits-ping').exists()).toBe(true)
    })

    it('turns red when the balance drops below 1k', async () => {
      state.available.value = 900
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Running low')
      expect(wrapper.find('button').classes()).toContain('text-error')
      expect(wrapper.find('.bg-error').exists()).toBe(true)
      expect(wrapper.find('button').classes()).not.toContain('text-warning')
    })

    it('turns green when the balance is plentiful', async () => {
      state.available.value = 60_000
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('Running low')
      expect(wrapper.find('button').classes()).toContain('text-success')
      expect(wrapper.find('.credits-ping').exists()).toBe(false)
    })

    it('stays quiet on a mid-range balance', async () => {
      state.available.value = 20_000
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('Running low')
      expect(wrapper.find('button').classes()).toContain('text-dimmed')
      expect(wrapper.find('.credits-ping').exists()).toBe(false)
    })
  })

  describe('the top-up packs', () => {
    it('offers every pack, priced and sized', async () => {
      const wrapper = await mount()

      expect(packButtons(wrapper)).toHaveLength(CREDIT_PACKS.length)
      expect(wrapper.text()).toContain('$')
    })

    // The featured pack is the recommendation; a discount badge on it as well
    // would compete with that.
    it('badges the featured pack as best value and the rest by discount', async () => {
      const wrapper = await mount()

      expect(wrapper.findAll('.best-badge').length).toBeLessThanOrEqual(1)
      if (CREDIT_PACKS.some(p => p.featured)) {
        expect(wrapper.text()).toContain('Best value')
      }
    })

    it('says where the payment happens before sending anyone there', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('redirected to Stripe')
    })
  })

  describe('buying', () => {
    it('starts a checkout for the pack that was clicked', async () => {
      const wrapper = await mount()
      await packButtons(wrapper)[0]!.trigger('click')
      await vi.waitFor(() => expect(post).toHaveBeenCalled())
      await flushPromises()

      expect(post.mock.calls[0]![0]).toBe('/api/billing/checkout-credits')
      expect(post.mock.calls[0]![1]).toMatchObject({
        method: 'POST',
        body: { packId: CREDIT_PACKS[0]!.id }
      })
      expect((globalThis.location as { href: string }).href).toBe('https://checkout.stripe/x')
    })

    // Two clicks would open two Stripe sessions for the same intent.
    it('locks every pack while one checkout is opening', async () => {
      let release!: (v: { url: string | null }) => void
      post.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      const wrapper = await mount()

      await packButtons(wrapper)[0]!.trigger('click')
      await wrapper.vm.$nextTick()
      expect(packButtons(wrapper).every(b => b.attributes('disabled') !== undefined)).toBe(true)

      await packButtons(wrapper)[1]!.trigger('click')
      release({ url: null })
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())
      await flushPromises()
      expect(post).toHaveBeenCalledTimes(1)
    })

    // A checkout that returns no URL has silently failed; treating it as success
    // would leave the user staring at an unchanged page.
    it('reports a checkout that came back without a URL', async () => {
      post.mockResolvedValueOnce({ url: null })
      const wrapper = await mount()
      await packButtons(wrapper)[0]!.trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({
        level: 'error',
        description: 'Could not start checkout — try again in a moment.'
      })))
    })

    // Billing not being configured is an operator state, not a user error.
    it('softens a 503 into a notice rather than an error', async () => {
      post.mockRejectedValueOnce({ statusCode: 503 })
      const wrapper = await mount()
      await packButtons(wrapper)[0]!.trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'info' })))
    })

    it('unlocks the packs again after a failure', async () => {
      post.mockRejectedValueOnce(new Error('nope'))
      const wrapper = await mount()
      await packButtons(wrapper)[0]!.trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())
      await wrapper.vm.$nextTick()

      expect(packButtons(wrapper)[0]!.attributes('disabled')).toBeUndefined()
    })
  })

  // A balance shown from a cache is a balance that can already be wrong; opening
  // the popover is exactly when it matters.
  it('refreshes the balance when the popover opens', async () => {
    const wrapper = await mount()

    wrapper.findComponent(PopoverStub).vm.$emit('update:open', true)
    await vi.waitFor(() => expect(state.refresh).toHaveBeenCalled())
  })
})
