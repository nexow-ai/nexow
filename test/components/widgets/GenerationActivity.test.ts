// The live "what it's doing" feed while a widget generates. It exists because the
// old blank "// Generating…" pause made the creator feel frozen, so what it owes
// the user is CONTINUOUS EVIDENCE that work is happening: a status line, the
// model's summarized reasoning, a chip per reference doc and web search, and the
// code as it streams.
//
// The state is read per-widget from a shared store rather than held locally —
// that is what lets the feed survive the prompt panel remounting mid-run, which
// is the failure this component was built to fix.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import GenerationActivity from '~/components/widgets/GenerationActivity.vue'

interface DocRead { path: string, done: boolean }
interface Search { query?: string, done: boolean }
interface Probe { host: string, done: boolean, agent?: string }
interface AgentLane { id: string, state: 'working' | 'done', count?: number, issues?: number }

interface GenState {
  phase: Ref<string>
  thinking: Ref<string>
  docReads: Ref<DocRead[]>
  searches: Ref<Search[]>
  probes: Ref<Probe[]>
  agents: Ref<AgentLane[]>
  streamedCode: Ref<string>
  statusLabel: Ref<string>
  busy: Ref<boolean>
  seen: string[]
}

const { state } = vi.hoisted(() => ({ state: { seen: [] } as unknown as GenState }))
state.phase = ref('writing')
state.thinking = ref('')
state.docReads = ref<DocRead[]>([])
state.searches = ref<Search[]>([])
state.probes = ref<Probe[]>([])
state.agents = ref<AgentLane[]>([])
state.streamedCode = ref('')
state.statusLabel = ref('Writing the widget…')
state.busy = ref(true)

vi.mock('~/composables/codegen/useWidgetGeneration', () => ({
  useWidgetGeneration: (id: string) => {
    state.seen.push(id)
    return {
      phase: state.phase,
      thinking: state.thinking,
      docReads: state.docReads,
      searches: state.searches,
      probes: state.probes,
      agents: state.agents,
      streamedCode: state.streamedCode
    }
  }
}))
vi.mock('~/composables/codegen/useGenerationStatus', () => ({
  useGenerationStatus: () => ({ statusLabel: state.statusLabel, busy: state.busy, phase: state.phase })
}))

beforeEach(() => {
  state.phase.value = 'writing'
  state.thinking.value = ''
  state.docReads.value = []
  state.searches.value = []
  state.probes.value = []
  state.agents.value = []
  state.streamedCode.value = ''
  state.statusLabel.value = 'Writing the widget…'
  state.busy.value = true
  state.seen = []
})

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(GenerationActivity, {
    props: { widgetId: 'w1', ...props },
    global: { stubs: { CodeBlock: true } }
  })

const code = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'CodeBlock' })
const chips = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('.rounded-md.border-default')

describe('GenerationActivity', () => {
  // Two widgets can generate at once; reading the wrong one's state would show a
  // widget somebody else's progress.
  it('reads the state of the widget it was given', async () => {
    await mount({ widgetId: 'w7' })

    expect(state.seen).toContain('w7')
  })

  describe('the status line', () => {
    it('spins while work is in flight', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Writing the widget…')
      expect(wrapper.find('.animate-spin').exists()).toBe(true)
    })

    it('ticks when the run finishes', async () => {
      state.busy.value = false
      state.phase.value = 'done'
      state.statusLabel.value = 'Ready'
      const wrapper = await mount()

      expect(wrapper.find('[name="i-lucide-check"]').exists()).toBe(true)
      expect(wrapper.find('.animate-spin').exists()).toBe(false)
    })

    // A failed run that still shows a spinner reads as a hang.
    it('warns when the run failed', async () => {
      state.busy.value = false
      state.phase.value = 'error'
      state.statusLabel.value = 'Generation failed'
      const wrapper = await mount()

      expect(wrapper.find('[name="i-lucide-triangle-alert"]').exists()).toBe(true)
      expect(wrapper.find('.text-error').exists()).toBe(true)
    })
  })

  describe('the reasoning panel', () => {
    // The panel only earns its space once there is something in it.
    it('appears only once the model has said something', async () => {
      const quiet = await mount()
      expect(quiet.text()).not.toContain('Reasoning')

      state.thinking.value = 'Checking which endpoint gives candles.'
      const loud = await mount()
      expect(loud.text()).toContain('Reasoning')
      expect(loud.text()).toContain('Checking which endpoint gives candles.')
    })

    // Summarized thinking arrives with its own line breaks.
    it('keeps the model\'s line breaks', async () => {
      state.thinking.value = 'One\nTwo'
      const wrapper = await mount()

      expect(wrapper.find('.whitespace-pre-wrap').exists()).toBe(true)
    })

    // It streams; without following the tail the user watches a stale first line
    // while the interesting part scrolls out of sight.
    it('follows the tail as reasoning streams in', async () => {
      state.thinking.value = 'One'
      const wrapper = await mount()
      const panel = wrapper.find('.overflow-auto').element
      Object.defineProperty(panel, 'scrollHeight', { value: 500, configurable: true })

      state.thinking.value = 'One\nTwo\nThree'
      await vi.waitFor(() => expect(panel.scrollTop).toBe(500))
    })
  })

  describe('the reference chips', () => {
    // Naming the venue is the point — "reading docs" says nothing about whether
    // it is looking at the right one.
    it('names the venue behind each doc read', async () => {
      state.docReads.value = [{ path: 'binance/rest.md', done: false }]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('BINANCE')
    })

    // A path with no leading segment (an absolute one) resolves to no venue at
    // all; the raw path is better than an empty chip.
    it('falls back to the raw path when no venue can be read from it', async () => {
      state.docReads.value = [{ path: '/orphan.md', done: true }]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('/orphan.md')
    })

    it('spins an in-flight read and ticks a finished one', async () => {
      state.docReads.value = [
        { path: 'binance/rest.md', done: true },
        { path: 'kraken/rest.md', done: false }
      ]
      const wrapper = await mount()

      expect(chips(wrapper)[0]!.find('.text-success').exists()).toBe(true)
      expect(chips(wrapper)[1]!.find('.animate-spin').exists()).toBe(true)
    })

    // Naming the host is the trust signal — "tested api.open-meteo.com" tells the
    // user the endpoint their widget depends on was actually verified.
    it('shows which endpoint the model probed', async () => {
      state.probes.value = [{ host: 'api.open-meteo.com', done: true }]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('api.open-meteo.com')
    })

    it('shows what the model searched the web for', async () => {
      state.searches.value = [{ query: 'binance klines endpoint', done: true }]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('binance klines endpoint')
      expect(wrapper.find('[name="i-lucide-globe"]').exists()).toBe(true)
    })

    // The query arrives after the search starts; a blank chip in the meantime
    // reads as a rendering bug.
    it('labels a search whose query has not arrived yet', async () => {
      state.searches.value = [{ done: false }]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Searching the web…')
    })

    it('shows no chip row at all when nothing has been read or searched', async () => {
      const wrapper = await mount()

      expect(chips(wrapper)).toHaveLength(0)
    })
  })

  describe('the streaming code', () => {
    it('shows the code as it arrives', async () => {
      state.streamedCode.value = 'export function render() {}'
      const wrapper = await mount()

      expect(code(wrapper).props('code')).toBe('export function render() {}')
    })

    // Before the first token there is nothing to show; an empty block reads as a
    // failure rather than as a wait.
    it('stands in for code that has not started yet', async () => {
      const wrapper = await mount()

      expect(code(wrapper).props('code')).toBe('// Generating…')
    })

    // In the chat bubble the built code lands as a version, so a live preview
    // would duplicate it.
    it('can be hidden where the code lands elsewhere', async () => {
      state.streamedCode.value = 'CODE'
      const wrapper = await mount({ hideCode: true })

      expect(code(wrapper).exists()).toBe(false)
      expect(wrapper.text()).toContain('Writing the widget…')
    })
  })

  // Inside the pending chat bubble the composer below has grown into the build stage,
  // which still carries the chips and the code. Showing those a second time — clipped
  // differently, scrolling separately — read as two runs at once, so there the feed is
  // one line: what is happening, and where in the thread. The reasoning is the
  // exception: it now shows live in the bubble too, not just in the build stage.
  describe('the compact form', () => {
    // The stage right below the bubble still spells out the chips and the code.
    // Printing those here too put the same thing on screen twice for one run — so
    // the bubble keeps the SIGN that a reply is coming, and the sentence stays for
    // screen readers, who have no stage to look at.
    it('shows a typing indicator rather than a second copy of the status', async () => {
      const wrapper = await mount({ compact: true })

      expect(wrapper.find('.ga-dots').exists()).toBe(true)
      expect(wrapper.find('.sr-only').text()).toBe('Writing the widget…')
      expect(wrapper.find('[role="status"]').exists()).toBe(true)
    })

    it('swaps the indicator for an outcome mark once the run settles', async () => {
      state.busy.value = false
      state.phase.value = 'error'
      const wrapper = await mount({ compact: true })

      expect(wrapper.find('.ga-dots').exists()).toBe(false)
      expect(wrapper.find('[name="i-lucide-triangle-alert"]').exists()).toBe(true)
    })

    // The reasoning now shows live in the thread — this is the one thing that used
    // to be left entirely to the build stage below the composer.
    it('shows the reasoning live, but leaves the chips and code to the build stage', async () => {
      state.thinking.value = 'Checking which endpoint gives candles.'
      state.docReads.value = [{ path: 'binance/rest.md', done: false }]
      state.searches.value = [{ query: 'binance klines endpoint', done: true }]
      state.streamedCode.value = 'CODE'
      const wrapper = await mount({ compact: true })

      expect(wrapper.text()).toContain('Writing the widget…')
      expect(wrapper.text()).toContain('Reasoning')
      expect(wrapper.text()).toContain('Checking which endpoint gives candles.')
      expect(wrapper.text()).not.toContain('BINANCE')
      expect(chips(wrapper)).toHaveLength(0)
      expect(code(wrapper).exists()).toBe(false)
    })
  })

  // The agent lanes: every concurrent worker of the build visible, not just the
  // main builder the status line narrates. Today that is the verifier, which
  // lints + probes the written module while the model finishes its prose.
  describe('the agent lanes', () => {
    it('shows a working verifier with how many endpoints it is probing', async () => {
      state.agents.value = [{ id: 'verifier', state: 'working', count: 2 }]
      const wrapper = await mount()
      expect(wrapper.text()).toContain('Verifier probing 2 endpoint(s)…')
    })

    it('shows a clean pass and an issues-found state distinctly', async () => {
      state.agents.value = [{ id: 'verifier', state: 'done', issues: 0 }]
      const clean = await mount()
      expect(clean.text()).toContain('Verifier: checks passed')

      state.agents.value = [{ id: 'verifier', state: 'done', issues: 2 }]
      const issues = await mount()
      expect(issues.text()).toContain('Verifier found 2 issue(s) — fixing')
    })

    it('keeps the verifier visible in the compact chat-bubble form', async () => {
      state.agents.value = [{ id: 'verifier', state: 'working', count: 1 }]
      const wrapper = await mount({ compact: true })
      expect(wrapper.text()).toContain('Verifier probing 1 endpoint(s)…')
    })

    it('renders no lane row when no concurrent agent is at work', async () => {
      const wrapper = await mount()
      expect(wrapper.text()).not.toContain('Verifier')
    })
  })
})
