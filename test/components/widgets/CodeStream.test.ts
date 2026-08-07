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

  // The reasoning now shows live in the pending chat bubble (WidgetsGenerationActivity)
  // instead — showing it here too, clipped and scrolling separately, read as two runs
  // happening at once. See GenerationActivity.test.ts for the reasoning coverage.
  it('does not render the reasoning — that now lives in the chat bubble', async () => {
    const gen = useWidgetGeneration(WIDGET_ID)
    gen.thinking.value = 'Picking a chart library'
    const wrapper = await mountStage()
    await settle()

    expect(wrapper.text()).not.toContain('Picking a chart library')
    expect(wrapper.find('.cs-think').exists()).toBe(false)

    gen.streamedCode.value = 'const x = 1'
    await settle()
    expect(wrapper.findAll('.cs-line')).toHaveLength(1)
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
})
