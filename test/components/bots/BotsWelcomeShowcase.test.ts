import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotsWelcomeShowcase from '~/components/bots/BotsWelcomeShowcase.vue'

describe('BotsWelcomeShowcase', () => {
  beforeEach(() => {
    // Keep the scene cycle running in tests (component skips it under reduced motion).
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    }))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('renders the welcome pitch and primary CTAs', async () => {
    const wrapper = await mountSuspended(BotsWelcomeShowcase)

    expect(wrapper.text()).toContain('Your markets, watched for you')
    expect(wrapper.text()).toContain('Create your first bot')
    expect(wrapper.text()).toContain('Describe one with AI')
    expect(wrapper.text()).toContain('Skip intro')
  })

  it('emits create / describe / dismiss from the actions', async () => {
    const wrapper = await mountSuspended(BotsWelcomeShowcase)

    await wrapper.get('button').trigger('click') // Skip intro (first button)
    expect(wrapper.emitted('dismiss')).toHaveLength(1)

    const buttons = wrapper.findAll('button')
    const create = buttons.find((b) => b.text().includes('Create your first bot'))
    const describe = buttons.find((b) => b.text().includes('Describe one with AI'))
    expect(create).toBeTruthy()
    expect(describe).toBeTruthy()
    await create!.trigger('click')
    await describe!.trigger('click')
    expect(wrapper.emitted('create')).toHaveLength(1)
    expect(wrapper.emitted('describe')).toHaveLength(1)
  })

  it('cycles capability scenes on a timer', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const wrapper = await mountSuspended(BotsWelcomeShowcase)

    expect(wrapper.text()).toContain('Always on watch')
    await vi.advanceTimersByTimeAsync(4200)
    expect(wrapper.text()).toContain('Recipes, AI, or by hand')
    await vi.advanceTimersByTimeAsync(4200)
    expect(wrapper.text()).toContain('Alerts where you need them')
  })
})
