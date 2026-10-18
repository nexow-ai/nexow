import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CodeStream from '~/components/widgets/CodeStream.vue'
import { useWidgetGeneration, clearWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'

// The live build stage the composer expands into. Shiki is stubbed with a
// pass-through so these tests assert the STAGE's behaviour — splitting the stream
// into lines, marking only the new ones, the follow/unfollow camera — rather than
// re-testing the highlighter.
vi.mock('~/components/code/highlight.client', () => ({
  streamHighlighter: vi.fn(() => async (code: string) => code.split('\n').map((l) => `<span class="line">${l}</span>`)),
  highlightCode: vi.fn(async (code: string) =>
    code
      .split('\n')
      .map((l) => `<span class="line">${l}</span>`)
      .join('\n')
  ),
  highlightCodeHtml: vi.fn(async (code: string) => `<pre><code>${code}</code></pre>`)
}))

const WIDGET_ID = 'stage-widget'

/** Let the throttled highlight pass (90ms) and the DOM settle. */
async function settle() {
  await vi.advanceTimersByTimeAsync(120)
  await nextTick()
  await nextTick()
}

describe('WidgetsCodeStream', () => {
  beforeEach(() => {
    clearWidgetGeneration(WIDGET_ID)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function mountStage() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const wrapper = await mountSuspended(CodeStream, { props: { widgetId: WIDGET_ID } })
    return wrapper
  }

  it('renders the streamed source one element per line', async () => {
    const gen = useWidgetGeneration(WIDGET_ID)
    const wrapper = await mountStage()

    gen.streamedCode.value = 'const a = 1\nconst b = 2\nexport function render() {}'
    await settle()

    expect(wrapper.findAll('.cs-line')).toHaveLength(3)
    expect(wrapper.html()).toContain('export function render()')
  })

  it('animates only the lines that are new since the last pass', async () => {
    const gen = useWidgetGeneration(WIDGET_ID)
    const wrapper = await mountStage()

    gen.streamedCode.value = 'a\nb'
    await settle()
    expect(wrapper.findAll('.cs-line--new')).toHaveLength(2)

    // Two more lines arrive: the first two have already been seen, so only the
    // arrivals materialize (otherwise the whole file re-animates every chunk).
    gen.streamedCode.value = 'a\nb\nc\nd'
    await settle()
    const lines = wrapper.findAll('.cs-line')
    expect(lines).toHaveLength(4)
    expect(lines.filter((l) => l.classes('cs-line--new'))).toHaveLength(2)
  })

  // The full reasoning lives in the pending chat bubble (WidgetsGenerationActivity).
  // The stage only borrows its NEWEST line for the empty slot — the wait is where the
  // eye is — and drops it the moment code lands, so there is never a second readout
  // competing with the code. See GenerationActivity.test.ts for the full feed.
  it('shows the latest reasoning line while empty, and only until code lands', async () => {
    const gen = useWidgetGeneration(WIDGET_ID)
    gen.thinking.value = 'Checking the endpoint\n\nPicking a chart library'
    const wrapper = await mountStage()
    await settle()

    expect(wrapper.find('.code-stream-thought').text()).toBe('Picking a chart library')
    expect(wrapper.text()).not.toContain('Checking the endpoint')

    gen.streamedCode.value = 'const x = 1'
    await settle()
    expect(wrapper.findAll('.cs-line')).toHaveLength(1)
    expect(wrapper.find('.code-stream-thought').exists()).toBe(false)
  })

  it('resets between runs so the next build materializes from scratch', async () => {
    const gen = useWidgetGeneration(WIDGET_ID)
    const wrapper = await mountStage()

    gen.streamedCode.value = 'a\nb\nc'
    await settle()
    expect(wrapper.findAll('.cs-line')).toHaveLength(3)

    // A fresh turn empties the buffer before it starts writing again.
    gen.streamedCode.value = ''
    await settle()
    expect(wrapper.findAll('.cs-line')).toHaveLength(0)

    gen.streamedCode.value = 'x'
    await settle()
    expect(wrapper.findAll('.cs-line--new')).toHaveLength(1)
  })

  it('is a window, not an editor: nothing in it is editable', async () => {
    const gen = useWidgetGeneration(WIDGET_ID)
    const wrapper = await mountStage()
    gen.streamedCode.value = 'const a = 1'
    await settle()

    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.find('[contenteditable="true"]').exists()).toBe(false)
    expect(wrapper.attributes('aria-readonly')).toBe('true')
  })

  it('follows the tail while code streams unless the reader scrolls up', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    } as MediaQueryList)

    const gen = useWidgetGeneration(WIDGET_ID)
    const wrapper = await mountStage()
    const viewport = wrapper.find('.code-stream-viewport').element as HTMLElement

    Object.defineProperty(viewport, 'clientHeight', { value: 200, configurable: true })
    Object.defineProperty(viewport, 'scrollHeight', { value: 400, configurable: true })
    let scrollTop = 0
    Object.defineProperty(viewport, 'scrollTop', {
      get: () => scrollTop,
      set: (v: number) => { scrollTop = v },
      configurable: true
    })

    gen.streamedCode.value = 'line one\nline two'
    await settle()
    expect(scrollTop).toBe(200)

    Object.defineProperty(viewport, 'scrollHeight', { value: 800, configurable: true })
    scrollTop = 100
    viewport.dispatchEvent(new Event('scroll'))

    gen.streamedCode.value = 'line one\nline two\nline three\nline four'
    await settle()
    expect(scrollTop).toBe(100)
    expect(wrapper.find('.code-stream-resume').exists()).toBe(true)

    await wrapper.find('.code-stream-resume').trigger('click')
    expect(scrollTop).toBe(600)
    expect(wrapper.find('.code-stream-resume').exists()).toBe(false)
  })

  // The stage shows EVERY worker of the build: the verifier's lane chip, and its
  // probes attributed so they read as the second participant's, not the model's.
  it('shows the verifier lane and attributes its probes', async () => {
    const gen = useWidgetGeneration(WIDGET_ID)
    const wrapper = await mountStage()

    gen.agents.value = [{ id: 'verifier', state: 'working', count: 2 }]
    gen.probes.value = [
      { host: 'api.open-meteo.com', done: true },
      { host: 'api.broken.example', done: false, agent: 'verifier' }
    ]
    await settle()

    const text = wrapper.text()
    expect(text).toContain('Verifier probing 2 endpoint(s)…')
    // The model's own probe shows bare; the verifier's carries its lane name.
    expect(text).toContain('api.open-meteo.com')
    expect(text).toContain('Verifier · api.broken.example')

    gen.agents.value = [{ id: 'verifier', state: 'done', issues: 1 }]
    await settle()
    expect(wrapper.text()).toContain('Verifier found 1 issue(s) — fixing')
  })
})
