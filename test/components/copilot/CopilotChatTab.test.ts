// Every settled Copilot turn shows what it cost — wall-clock across the WHOLE tool
// loop plus the tokens it spent — so the reasoning dial carries a visible price tag.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotChatTab from '~/components/copilot/CopilotChatTab.vue'
import { zeroUsage } from '~/codegen/usage'

const messages = ref<any[]>([])
const status = ref('ready')
const pending = ref<any[]>([])

// Hoisted so the assertions and the component share one set of spies.
const api = vi.hoisted(() => ({
  send: vi.fn(),
  regenerate: vi.fn(),
  stop: vi.fn()
}))

vi.mock('~/composables/copilot/useCopilot', () => ({
  useCopilot: () => ({
    messages,
    status,
    pending,
    isEmpty: computed(() => messages.value.length === 0),
    isStreaming: computed(() => status.value === 'streaming'),
    model: ref('claude-opus-4-8'),
    sessionUsage: ref(zeroUsage()),
    copilotPrefs: ref({
      connectorsEnabled: true,
      widgetsEnabled: true,
      webSearch: true,
      tradingEnabled: true,
      reasoningLevel: 'fast',
      controlsOpen: false
    }),
    send: api.send,
    regenerate: api.regenerate,
    stop: api.stop,
    attachFiles: vi.fn(),
    removeAttachment: vi.fn(),
    // The nested thread-tab strip reads these off the same composable. An empty
    // `tabs` renders no strip, keeping these cases about the transcript + composer
    // (CopilotThreadTabs.test.ts covers the strip itself).
    tabs: ref([]),
    openConversation: vi.fn(),
    closeThreadTab: vi.fn(),
    newChat: vi.fn()
  })
}))

const stubs = {
  UIcon: true,
  UButton: true,
  UKbd: true,
  UTooltip: true,
  USelect: true,
  // Named + clickable: the submit button's behaviour in each `status` is under test.
  // 'click' stays out of `emits` so the parent's @click lands natively, exactly as it
  // does on the real component.
  UChatPromptSubmit: {
    name: 'UChatPromptSubmit',
    props: ['status'],
    emits: ['stop', 'reload'],
    template: '<button class="submit" />'
  },
  CopilotAttachment: true,
  CopilotEventItem: { props: ['event', 'active'], template: '<div class="event" />' },
  // Mirrors the real composer: v-model plus a vanishAndSubmit() that emits `vanish`.
  CommonPlaceholdersAndVanishInput: {
    props: ['modelValue'],
    emits: ['update:modelValue', 'vanish'],
    template: '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
    methods: {
      vanishAndSubmit(this: any) {
        this.$emit('vanish', this.modelValue)
      }
    }
  }
}

const mount = () => mountSuspended(CopilotChatTab, { global: { stubs } })

/** The turn-cost line, or null when the turn doesn't show one. Targeted rather than
 *  matched against the whole panel — the boot line also contains a "·". */
const metaLine = (wrapper: Awaited<ReturnType<typeof mount>>) => {
  const p = wrapper.find('p.tabular-nums')
  return p.exists() ? p.text() : null
}

const assistant = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  role: 'assistant',
  events: [{ id: 'e1', type: 'text', text: 'done', done: true }],
  status: 'done',
  ...over
})

const usage = (input: number, output: number) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: 0,
  cacheWriteTokens: 0
})

beforeEach(() => {
  messages.value = []
  pending.value = []
  status.value = 'ready'
  api.send.mockClear()
  api.regenerate.mockClear()
})

// A failed turn leaves the conversation in 'error' — settled, nothing in flight. The
// composer has to keep working from there, or the panel reads as dead: the user types,
// clicks send, and nothing at all happens for the rest of the thread.
describe('CopilotChatTab composer after a failed turn', () => {
  const type = async (wrapper: Awaited<ReturnType<typeof mount>>, text: string) => {
    const ta = wrapper.find('textarea')
    await ta.setValue(text)
  }

  it('sends a new prompt while the last turn is in error', async () => {
    status.value = 'error'
    const wrapper = await mount()
    await type(wrapper, 'try again please')
    await wrapper.find('button.submit').trigger('click')
    expect(api.send).toHaveBeenCalledWith('try again please')
  })

  it('still blocks a second send while a turn is in flight', async () => {
    status.value = 'streaming'
    const wrapper = await mount()
    await type(wrapper, 'impatient')
    await wrapper.find('button.submit').trigger('click')
    expect(api.send).not.toHaveBeenCalled()
  })

  it('retries the last turn when the composer is empty', async () => {
    status.value = 'error'
    const wrapper = await mount()
    wrapper.findComponent({ name: 'UChatPromptSubmit' }).vm.$emit('reload')
    expect(api.regenerate).toHaveBeenCalled()
  })

  it('never discards typed text to re-run the previous prompt', async () => {
    status.value = 'error'
    const wrapper = await mount()
    await type(wrapper, 'a different question')
    wrapper.findComponent({ name: 'UChatPromptSubmit' }).vm.$emit('reload')
    expect(api.regenerate).not.toHaveBeenCalled()
  })
})

describe('CopilotChatTab turn cost', () => {
  it('shows the wall-clock and token count under a settled turn', async () => {
    messages.value = [assistant({ durationMs: 12_400, usage: usage(3000, 200) })]
    expect(metaLine(await mount())).toBe('12.4s · 3.2k tokens')
  })

  it('shows nothing while the turn is still running', async () => {
    messages.value = [assistant({ status: 'running', durationMs: 12_400, usage: usage(3000, 200) })]
    expect(metaLine(await mount())).toBeNull()
  })

  it('still reports the cost of a turn that errored — the tokens were spent', async () => {
    messages.value = [assistant({ status: 'error', durationMs: 4_000, usage: usage(900, 100) })]
    expect(metaLine(await mount())).toBe('4s · 1k tokens')
  })

  it('shows the time alone on a turn that spent no tokens — no stray separator', async () => {
    messages.value = [assistant({ durationMs: 800 })]
    expect(metaLine(await mount())).toBe('800ms')
  })
})
