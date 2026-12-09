import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatStatusLine from '~/components/widgets/chat/StatusLine.vue'

const gen = {
  generating: ref(true),
  startedAt: ref<number | null>(null),
  events: ref<any[]>([]),
  outputChars: ref(0),
  phase: ref('thinking'),
  streamedCode: ref(''),
  streamPath: ref('')
}
vi.mock('~/composables/codegen/useWidgetGeneration', () => ({ useWidgetGeneration: () => gen }))
const builds = ref<Record<string, any>>({})
vi.mock('~/composables/widgets/useWidgetBuildJobs', () => ({
  useWidgetBuildState: () => builds,
  useWidgetBuildLive: () => ref({}),
  useWidgetBuildJobs: () => ({ start: vi.fn(), stop: vi.fn(), refresh: vi.fn() }),
  useWidgetBuildFailures: () => ref({}),
  markWidgetTurnSettled: vi.fn()
}))
const stubs = { UiNexowMarkIcon: { template: '<i class="nexow-mark-stub" />' } }

describe('WidgetsChatStatusLine', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    gen.generating.value = true
    gen.startedAt.value = 100_000
    gen.events.value = []
    gen.outputChars.value = 0
    gen.phase.value = 'thinking'
    builds.value = {}
  })
  afterEach(() => { vi.useRealTimers() })

  const mount = (props: any = {}) => mountSuspended(WidgetsChatStatusLine, { props: { widgetId: 'w1', ...props }, global: { stubs } })

  it('ticks the elapsed seconds beside the Nexow working mark', async () => {
    const w = await mount()
    expect(w.text()).toContain('(0s')
    expect(w.find('.wc-mark .nexow-mark-stub').exists()).toBe(true)
    expect(w.find('.wc-mark-ring').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(2_200)
    expect(w.text()).toContain('(2s')
  })

  it('shows no token counts, and minutes once past a minute', async () => {
    gen.events.value = [{ id: 'u', type: 'usage', round: 1, usage: { inputTokens: 10, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 } }]
    gen.outputChars.value = 700
    gen.startedAt.value = 100_000 - 707_000
    const w = await mount()
    expect(w.text()).not.toContain('tokens')
    expect(w.text()).toContain('(11m 47s')
  })

  it('names the checklist step in progress and how far along the list is', async () => {
    gen.events.value = [{ id: 'td', type: 'todo', items: [
      { text: 'Leer el widget', status: 'done' },
      { text: 'Construir los indicadores', status: 'in_progress' },
      { text: 'Herramientas de dibujo', status: 'pending' }
    ] }]
    const w = await mount()
    expect(w.find('.wc-status-verb').text()).toBe('Construir los indicadores…')
    expect(w.text()).toContain('1/3')
  })

  it('names the tool in flight instead of a verb, and the subagent at work', async () => {
    gen.events.value = [{ id: 't', type: 'tool', name: 'write_file', status: 'running', input: { path: 'lib/api.js' } }]
    const w = await mount()
    expect(w.find('.wc-status-verb').text()).toBe('Writing lib/api.js…')
    gen.events.value = [{ id: 'agent:x', type: 'agent', role: 'research', status: 'working', title: 'find tides' }]
    await vi.advanceTimersByTimeAsync(0)
    expect(w.find('.wc-status-verb').text()).toBe('Research: find tides…')
  })

  it('offers esc to interrupt and emits stop', async () => {
    const w = await mount({ queued: 2 })
    expect(w.text()).toContain('2 queued')
    // The key is drawn as a key (UKbd), not spelled out in the sentence.
    expect(w.find('.wc-status-stop .wc-status-kbd').attributes('value')).toBe('escape')
    expect(w.find('.wc-status-stop').text().trim()).toBe('to interrupt')
    await w.find('.wc-status-stop').trigger('click')
    expect(w.emitted('stop')).toHaveLength(1)
    expect(w.find('[role="status"]').exists()).toBe(true)
  })

  it('a detached build reads from the job: elapsed since it was created, its tool, and "in the background"', async () => {
    gen.generating.value = false
    gen.startedAt.value = null
    builds.value = {
      w1: {
        jobId: 'j',
        status: 'running',
        updatedAt: 95_000,
        createdAt: 80_000,
        events: [
          { id: 'u', type: 'usage', round: 1, usage: { inputTokens: 1, outputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0 } },
          { id: 't', type: 'tool', name: 'probe_url', status: 'running', input: { url: 'https://api.tides.example/v1' } }
        ]
      }
    }
    const w = await mount()
    expect(w.text()).toContain('(20s')
    expect(w.text()).not.toContain('tokens')
    expect(w.find('.wc-status-verb').text()).toBe('Testing api.tides.example…')
    builds.value = { w1: { jobId: 'j', status: 'running', updatedAt: 95_000, createdAt: 80_000, events: [] } }
    await vi.advanceTimersByTimeAsync(0)
    expect(w.text()).toContain('in the background')
  })
})
