import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatTranscript from '~/components/widgets/chat/Transcript.vue'

const gen = { generating: ref(false), events: ref<any[]>([]), streamedCode: ref(''), streamPath: ref(''), startedAt: ref<number | null>(null) }
vi.mock('~/composables/codegen/useWidgetGeneration', () => ({ useWidgetGeneration: () => gen }))
const builds = ref<Record<string, any>>({})
const buildLive = ref<Record<string, any[]>>({})
vi.mock('~/composables/widgets/useWidgetBuildJobs', () => ({
  useWidgetBuildState: () => builds,
  useWidgetBuildLive: () => buildLive,
  useWidgetBuildJobs: () => ({ start: vi.fn(), stop: vi.fn(), refresh: vi.fn(), drive: vi.fn(), stopDriving: vi.fn() }),
  useWidgetBuildFailures: () => ref({}),
  markWidgetTurnSettled: vi.fn()
}))

const stubs = {
  UIcon: true,
  UButton: { props: ['disabled'], emits: ['click'], template: '<button :disabled="disabled" v-bind="$attrs" @click="$emit(\'click\')"><slot /></button>' },
  WidgetsAiGateBanner: { template: '<div class="ai-gate-banner" />' },
  CodeStreamView: { props: ['code'], template: '<pre class="code-stream-stub">{{ code }}</pre>' },
  CodeMarkdownBody: { props: ['source', 'active'], template: '<div class="md-stub" :data-active="active">{{ source }}</div>' }
}
const mount = (props: any) =>
  mountSuspended(WidgetsChatTranscript, { props: { widgetId: 'w1', history: [], ...props }, global: { stubs } })

beforeEach(() => {
  gen.generating.value = false
  builds.value = {}
  buildLive.value = {}
  gen.events.value = []
  gen.streamedCode.value = ''
  gen.streamPath.value = ''
})

describe('WidgetsChatTranscript', () => {
  it('renders a legacy message (actions + content) as rows', async () => {
    const w = await mount({
      messages: [
        { id: 'u1', role: 'user', content: 'tides' },
        { id: 'a1', role: 'assistant', content: 'Built it.', actions: [{ kind: 'probe', detail: 'api.example', done: true }, { kind: 'writing', done: true }], durationMs: 2000 }
      ]
    })
    expect(w.find('.wc-row--user .wc-user-text').text()).toBe('tides')
    // The builder's calls fold into one "work done" line; opening it shows the rows.
    expect(w.findAll('.wc-row--tool')).toHaveLength(0)
    expect(w.find('.wc-row--work').text()).toContain('Work done')
    await w.find('.wc-row--work .wc-row-head').trigger('click')
    expect(w.findAll('.wc-row--tool').map((r) => r.attributes('data-tool'))).toEqual(['probe_url', 'write_file'])
    expect(w.find('.wc-row--text .md-stub').text()).toBe('Built it.')
    expect(w.find('[data-message-id="a1"]').exists()).toBe(true)
  })

  it('lends the turn\'s time only to a sole untimed reasoning block, never to several', async () => {
    const w = await mount({
      messages: [
        { id: 'u1', role: 'user', content: 'go' },
        { id: 'a1', role: 'assistant', content: 'one', durationMs: 116_000, events: [{ id: 'th', type: 'thinking', text: 'a', done: true }, { id: 'x', type: 'text', text: 'one', done: true }] },
        { id: 'u2', role: 'user', content: 'again' },
        {
          id: 'a2', role: 'assistant', content: 'two', durationMs: 116_000,
          events: [
            { id: 'th1', type: 'thinking', text: 'a', done: true },
            { id: 'p', type: 'tool', name: 'probe_url', status: 'done' },
            { id: 'th2', type: 'thinking', text: 'b', done: true },
            { id: 'th3', type: 'thinking', text: 'c', done: true, ms: 4_000 },
            { id: 'y', type: 'text', text: 'two', done: true }
          ]
        }
      ]
    })
    const labels = w.findAll('.wc-row--thinking .wc-row-head').map((r) => r.attributes('aria-label'))
    expect(labels).toEqual(['Thought for 116s', 'Thought', 'Thought', 'Thought for 4s'])
  })

  it('paints the pending message from the live timeline, with the running write expanded', async () => {
    gen.generating.value = true
    gen.events.value = [
      { id: 'th', type: 'thinking', text: 'hmm', done: true },
      { id: 'todo', type: 'todo', items: [{ text: 'a', status: 'in_progress' }] },
      { id: 'agent:tu', type: 'agent', role: 'research', status: 'done', title: 't' },
      { id: 'c1', type: 'tool', name: 'probe_url', status: 'done', agent: 'tu' },
      { id: 'w', type: 'tool', name: 'write_file', status: 'running', input: { path: 'lib/a.js' } },
      { id: 'tx', type: 'text', text: 'Writing…', done: false }
    ]
    gen.streamedCode.value = 'export const a = 1'
    gen.streamPath.value = 'lib/a.js'
    const w = await mount({ messages: [{ id: 'u1', role: 'user', content: 'go' }, { id: 'a1', role: 'assistant', content: '', pending: true }], busy: true })
    expect(w.find('.wc-row--thinking').exists()).toBe(true)
    expect(w.find('.wc-row--todo').exists()).toBe(true)
    expect(w.find('.wc-row--task').exists()).toBe(true)
    // The research agent's probe nests under the card, not in the main flow.
    expect(w.findAll('.wc-turn--assistant > .wc-row--tool')).toHaveLength(1)
    expect(w.find('.code-stream-stub').text()).toBe('export const a = 1')
    expect(w.find('.md-stub').attributes('data-active')).toBe('true')
    // No meta/like/report while streaming.
    expect(w.find('.report-build-btn').exists()).toBe(false)
  })

  it('flags the flashed turn, offers edit only on the latest typed prompt, and emits what the host handles', async () => {
    const w = await mount({
      messages: [
        { id: 'u1', role: 'user', content: 'a', at: 1 },
        { id: 'a1', role: 'assistant', content: 'ok', builtVersion: true, versionId: 'v1', options: ['Yes', 'No'] },
        { id: 'u2', role: 'user', content: 'b', at: 2 }
      ],
      flashId: 'a1',
      lastUserMessageId: 'u2'
    })
    expect(w.find('[data-message-id="a1"]').classes()).toContain('message-flash')
    expect(w.findAll('.user-msg-action').filter((b) => b.attributes('aria-label') === 'Edit')).toHaveLength(1)
    await w.find('.version-chip').trigger('click')
    expect(w.emitted('showVersion')?.[0]).toEqual(['v1'])
    await w.find('.like-build-btn').trigger('click')
    expect(w.emitted('like')?.[0]?.[0]).toMatchObject({ id: 'a1' })
    await w.find('.report-build-btn').trigger('click')
    expect(w.emitted('report')?.[0]?.[0]).toMatchObject({ id: 'a1' })
  })

  it('renders the truncated card by its own flag, interrupted and error rows, and local notes', async () => {
    const w = await mount({
      messages: [
        { id: 'u1', role: 'user', content: 'a' },
        { id: 'a1', role: 'assistant', content: '', error: true, truncated: true },
        { id: 'a2', role: 'assistant', content: 'partial', events: [{ id: 'x', type: 'text', text: 'partial', done: true }, { id: 'i', type: 'interrupted' }] }
      ],
      notes: [{ id: 'n1', kind: 'cost', text: '3 turns · 1k in', at: 1 }]
    })
    expect(w.find('.wc-row--error-card').text()).toContain('too big')
    expect(w.find('.wc-row--error-card [aria-label="Retry"]').exists()).toBe(false)
    expect(w.find('.wc-row--note-interrupted').text()).toContain('Interrupted')
    expect(w.find('.wc-row--note-cost').text()).toContain('3 turns')
  })

  // A build that failed keeps its work in the chat: every row it streamed, the error, and a
  // Retry that says it continues — and the resumed turn's timeline says where it picked up.
  it('renders a failed build with its whole timeline, a Retry that keeps the work, and the retry marker', async () => {
    const w = await mount({
      messages: [
        { id: 'u1', role: 'user', content: 'a crypto punk city' },
        {
          id: 'a1', role: 'assistant', content: '', error: true, retryable: true, resumable: true, aiUnavailable: true,
          events: [
            { id: 'x', type: 'text', text: 'Writing the city streets.', done: true },
            { id: 'e', type: 'error', message: 'Overloaded' }
          ]
        },
        { id: 'u2', role: 'user', content: 'again' },
        { id: 'a2', role: 'assistant', content: 'Built.', events: [{ id: 's', type: 'slice', n: 2, reason: 'retry' }, { id: 'y', type: 'text', text: 'Built.', done: true }] }
      ]
    })
    const turns = w.findAll('.wc-turn--assistant')
    expect(turns[0]!.text()).toContain('Writing the city streets.')
    expect(turns[0]!.text()).toContain('Overloaded')
    expect(turns[0]!.find('.wc-row--error-card [aria-label="Retry"]').exists()).toBe(true)
    expect(turns[0]!.find('.wc-retry-keeps').text()).toContain('Nothing is lost')
    expect(turns[1]!.text()).toContain('continuing from the saved work · part 2')
  })

  it('paints a background build’s bubble from the job’s progress when this tab does not own the turn', async () => {
    gen.generating.value = false
    gen.events.value = [{ id: 'stale', type: 'text', text: 'from an earlier turn', done: true }]
    builds.value = {
      w1: {
        jobId: 'j', status: 'running', updatedAt: 1,
        events: [
          { id: 'p1', type: 'tool', name: 'probe_url', status: 'done', input: { url: 'https://h.example/x' }, meta: { status: 200 } },
          { id: 'w1', type: 'tool', name: 'write_file', status: 'running', input: { path: 'index.js' } },
          { id: 'tx', type: 'text', text: 'Wiring it up', done: false }
        ]
      }
    }
    const w = await mount({ messages: [{ id: 'u1', role: 'user', content: 'go' }, { id: 'background-build', role: 'assistant', content: '', pending: true }], busy: true })
    expect(w.find('.wc-row--work').text()).toContain('Working')
    await w.find('.wc-row--work .wc-row-head').trigger('click')
    expect(w.findAll('.wc-row--tool').map((r) => r.attributes('data-tool'))).toEqual(['probe_url', 'write_file'])
    expect(w.find('.md-stub').text()).toBe('Wiring it up')
    expect(w.text()).not.toContain('from an earlier turn')
    // Rows are keyed by event id, so the stored message re-uses them when it lands.
    expect(w.find('[data-event-id="w1"]').exists()).toBe(true)
  })

  it('shows the empty state only with no messages and no notes', async () => {
    const w = await mount({ messages: [] })
    expect(w.find('.wc-empty').exists()).toBe(true)
  })
})
