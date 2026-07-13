// Every settled Copilot turn shows what it cost — wall-clock across the WHOLE tool
// loop plus the tokens it spent — so the reasoning dial carries a visible price tag.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotChatTab from '~/components/copilot/CopilotChatTab.vue'
import { zeroUsage } from '~/codegen/usage'

const messages = ref<any[]>([])
const status = ref('ready')

vi.mock('~/composables/copilot/useCopilot', () => ({
  useCopilot: () => ({
    messages,
    status,
    pending: ref([]),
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
    send: vi.fn(),
    attachFiles: vi.fn(),
    removeAttachment: vi.fn()
  })
}))

const stubs = {
  UIcon: true,
  UButton: true,
  UKbd: true,
  UTooltip: true,
  USelect: true,
  UChatPromptSubmit: true,
  CopilotAttachment: true,
  CopilotEventItem: { props: ['event', 'active'], template: '<div class="event" />' },
  CommonPlaceholdersAndVanishInput: { template: '<textarea />' }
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
  status.value = 'ready'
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
