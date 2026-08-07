// The one-time "which AI provider?" question, asked at first sign-in when the
// browser already holds a personal Anthropic key.
//
// It is deliberately NON-DISMISSIBLE with no close button: every downstream
// generation needs a resolved provider, so an Escape key that left the choice
// unmade would put the account in a state where nothing generates. The only two
// exits are the two answers.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AiProviderChoiceModal from '~/components/settings/AiProviderChoiceModal.vue'

const { state } = vi.hoisted(() => ({
  state: { choose: vi.fn() } as unknown as { open: Ref<boolean>, choose: ReturnType<typeof vi.fn> }
}))
state.open = ref(true)

mockNuxtImport('useAiProviderPrompt', () => () => ({ open: state.open, choose: state.choose }))

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  state.open.value = true
  vi.clearAllMocks()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

async function mount() {
  const wrapper = await mountSuspended(AiProviderChoiceModal, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}

const body = () => document.body
/** The two choice cards, private first. */
const choices = () => [...body().querySelectorAll('button')].filter(b => b.className.includes('border-default'))

describe('AiProviderChoiceModal', () => {
  it('stays closed until the prompt is raised', async () => {
    state.open.value = false
    await mount()

    expect(body().textContent).not.toContain('Choose your AI provider')
  })

  // It only appears when there IS a local key to keep, so it has to say why.
  it('explains why it is asking', async () => {
    await mount()

    expect(body().textContent).toContain('Choose your AI provider')
    expect(body().textContent).toContain('You already have a personal Anthropic key in this browser')
  })

  it('offers both providers with what each means', async () => {
    await mount()

    expect(body().textContent).toContain('Keep my private key')
    expect(body().textContent).toContain('Continue using your Anthropic key directly from this browser.')
    expect(body().textContent).toContain("Use Nexow's free AI keys")
    expect(body().textContent).toContain('no API key required')
  })

  it('records the private choice', async () => {
    await mount()
    choices()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(state.choose).toHaveBeenCalledWith('private')
  })

  it('records the platform choice', async () => {
    await mount()
    choices()[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(state.choose).toHaveBeenCalledWith('platform')
  })

  // Every generation downstream needs a resolved provider; an unanswered prompt
  // leaves the account unable to generate anything.
  it('cannot be escaped without answering', async () => {
    const wrapper = await mount()
    const modal = wrapper.findComponent({ name: 'UiModal' })

    expect(modal.props('dismissible')).toBe(false)
    expect(modal.props('close')).toBe(false)
  })
})
