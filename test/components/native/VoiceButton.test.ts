// The mic button for text composers. Three deliberate behaviours:
//
//   * NOTHING RENDERS without speech recognition. A dictation button that does
//     nothing when tapped is worse than an absent one, and on a phone the
//     composer toolbar has no room for a permanently disabled control.
//   * THE HOST OWNS THE TEXT. This emits settled phrases and lets the composer
//     decide where they land.
//   * GOING BUSY CLOSES THE MIC. Sending by voice makes the host busy; a mic left
//     open would keep transcribing into nothing — and dictation running unnoticed
//     is a privacy problem, not just a UI one.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import VoiceButton from '~/components/native/VoiceButton.vue'

interface VoiceState {
  voiceSupported: boolean
  listening: Ref<boolean>
  interim: Ref<string>
  voiceError: Ref<string | null>
  onPhrase: ((phrase: string) => void) | null
  toggleListening: ReturnType<typeof vi.fn>
  stopListening: ReturnType<typeof vi.fn>
}

// `ref` cannot be called inside vi.hoisted — the vue import is not initialized
// yet. Hoist the holder, fill the refs at module scope; the mock factory reads
// them lazily when the component actually calls the composable.
const { state } = vi.hoisted(() => ({
  state: {
    voiceSupported: true,
    onPhrase: null,
    toggleListening: vi.fn(),
    stopListening: vi.fn()
  } as unknown as VoiceState
}))
state.listening = ref(false)
state.interim = ref('')
state.voiceError = ref<string | null>(null)

mockNuxtImport('useVoiceInput', () => () => ({
  voiceSupported: state.voiceSupported,
  listening: state.listening,
  interim: state.interim,
  voiceError: state.voiceError,
  toggleListening: state.toggleListening,
  stopListening: state.stopListening
}))

beforeEach(() => {
  state.voiceSupported = true
  state.listening.value = false
  state.interim.value = ''
  state.voiceError.value = null
  vi.clearAllMocks()
  // Capture the phrase callback the button hands to the engine.
  state.toggleListening.mockImplementation((cb: (p: string) => void) => {
    state.onPhrase = cb
  })
})

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(VoiceButton, { props })

describe('VoiceButton', () => {
  // Rendering a disabled mic where dictation is impossible just costs toolbar
  // space and invites a tap that does nothing.
  it('renders nothing at all without speech recognition', async () => {
    state.voiceSupported = false
    const wrapper = await mount()

    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('renders a mic when dictation is possible', async () => {
    const wrapper = await mount()

    expect(wrapper.find('button.voice-btn').exists()).toBe(true)
    expect(wrapper.find('[name="i-lucide-mic-off"]').exists()).toBe(true)
  })

  describe('dictating', () => {
    it('starts and stops on click', async () => {
      const wrapper = await mount()
      await wrapper.find('button').trigger('click')

      expect(state.toggleListening).toHaveBeenCalled()
    })

    it('hands each settled phrase to the host', async () => {
      const wrapper = await mount()
      await wrapper.find('button').trigger('click')

      state.onPhrase!('buy some bitcoin')
      expect(wrapper.emitted('text')).toEqual([['buy some bitcoin']])
    })

    // The engine reports an empty phrase when an utterance resolves to nothing;
    // appending '' to a draft would move the caret for no reason.
    it('drops an empty phrase', async () => {
      const wrapper = await mount()
      await wrapper.find('button').trigger('click')

      state.onPhrase!('')
      expect(wrapper.emitted('text')).toBeUndefined()
    })

    it('streams the live guess for hosts that preview it', async () => {
      const wrapper = await mount()

      state.interim.value = 'buy some bit'
      await wrapper.vm.$nextTick()
      state.interim.value = ''
      await wrapper.vm.$nextTick()

      expect(wrapper.emitted('interim')).toEqual([['buy some bit'], ['']])
    })

    it('reports when it starts and stops listening', async () => {
      const wrapper = await mount()

      state.listening.value = true
      await wrapper.vm.$nextTick()
      state.listening.value = false
      await wrapper.vm.$nextTick()

      expect(wrapper.emitted('listening')).toEqual([[true], [false]])
    })
  })

  describe('the listening tell', () => {
    // A mic icon alone reads as a button, not a state — and an open mic nobody
    // noticed is a privacy problem.
    it('pulses and flips the icon while listening', async () => {
      state.listening.value = true
      const wrapper = await mount()

      expect(wrapper.find('.voice-pulse').exists()).toBe(true)
      expect(wrapper.find('[name="i-lucide-mic"]').exists()).toBe(true)
      expect(wrapper.find('button').classes()).toContain('voice-btn--on')
    })

    it('is quiet when idle', async () => {
      const wrapper = await mount()

      expect(wrapper.find('.voice-pulse').exists()).toBe(false)
      expect(wrapper.find('button').classes()).not.toContain('voice-btn--on')
    })

    it('announces the state to assistive tech', async () => {
      const idle = await mount()
      expect(idle.find('button').attributes('aria-pressed')).toBe('false')
      expect(idle.find('button').attributes('aria-label')).toBe('Dictate')

      state.listening.value = true
      const live = await mount()
      expect(live.find('button').attributes('aria-pressed')).toBe('true')
      expect(live.find('button').attributes('aria-label')).toBe('Stop dictating')
    })
  })

  describe('when the host goes busy', () => {
    it('greys out', async () => {
      const wrapper = await mount({ disabled: true })

      expect(wrapper.find('button').attributes('disabled')).toBeDefined()
    })

    // Sending by voice makes the host busy mid-utterance; the engine would
    // otherwise keep transcribing into a composer that is not listening.
    it('closes an open mic', async () => {
      state.listening.value = true
      const wrapper = await mount()

      await wrapper.setProps({ disabled: true })
      expect(state.stopListening).toHaveBeenCalled()
    })

    it('does nothing when the mic was already closed', async () => {
      const wrapper = await mount()

      await wrapper.setProps({ disabled: true })
      expect(state.stopListening).not.toHaveBeenCalled()
    })
  })

  describe('the tooltip', () => {
    it('names the action by default', async () => {
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'UTooltip' }).props('text')).toBe('Dictate')
    })

    // A mic that silently does nothing after a denied prompt is the worst case —
    // the reason belongs where the user is already pointing.
    it.each([
      ['denied', 'Microphone access was denied'],
      ['network', 'Dictation needs a connection']
    ])('explains a %s failure instead', async (err, text) => {
      state.voiceError.value = err
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'UTooltip' }).props('text')).toBe(text)
    })
  })

  it('scales to the toolbar around it', async () => {
    const small = await mount({ size: 'sm' })
    expect(small.find('button').classes()).toContain('voice-btn--sm')

    const tiny = await mount()
    expect(tiny.find('button').classes()).not.toContain('voice-btn--sm')
  })
})
