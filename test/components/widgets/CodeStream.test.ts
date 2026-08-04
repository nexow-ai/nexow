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

  it('holds the reasoning until the first line of source arrives', async () => {
    const gen = useWidgetGeneration(WIDGET_ID)
    gen.thinking.value = 'Picking a chart library'
    const wrapper = await mountStage()
    await settle()

    expect(wrapper.findAll('.cs-line')).toHaveLength(0)
    expect(wrapper.text()).toContain('Picking a chart library')

    gen.streamedCode.value = 'const x = 1'
    await settle()
    expect(wrapper.findAll('.cs-line')).toHaveLength(1)
  })

  // ---- The reasoning pane --------------------------------------------------
  // Summarized thinking used to stand in for the code window while it was empty,
  // which meant it arrived as one unscrolled blob and then vanished mid-sentence the
  // instant the first line of source landed. A build has two streams; this shows two.
  describe('the reasoning', () => {
    it('sets each thought on its own line and lights the newest one', async () => {
      const gen = useWidgetGeneration(WIDGET_ID)
      gen.thinking.value = 'Picking a chart library\nUsing the klines endpoint'
      const wrapper = await mountStage()
      await settle()

      const thoughts = wrapper.findAll('.cs-thought')
      expect(thoughts).toHaveLength(2)
      expect(thoughts[1]!.classes()).toContain('cs-thought--current')
      expect(thoughts[0]!.classes()).not.toContain('cs-thought--current')
    })

    it('folds down to its last line once the code takes over, and reopens on click', async () => {
      const gen = useWidgetGeneration(WIDGET_ID)
      gen.thinking.value = 'Picking a chart library\nUsing the klines endpoint'
      const wrapper = await mountStage()
      await settle()
      expect(wrapper.findAll('.cs-thought')).toHaveLength(2)

      gen.streamedCode.value = 'const x = 1'
      await settle()
      expect(wrapper.findAll('.cs-thought')).toHaveLength(0)
      // Folded, not gone: what it was thinking when it wrote that is asked afterwards.
      expect(wrapper.find('.cs-think-peek').text()).toBe('Using the klines endpoint')

      await wrapper.find('.cs-think-head').trigger('click')
      expect(wrapper.findAll('.cs-thought')).toHaveLength(2)
    })

    // The next build's thinking must open on its own, however the last one was left.
    it('hands the pane back to the build on a fresh run', async () => {
      const gen = useWidgetGeneration(WIDGET_ID)
      gen.thinking.value = 'First run'
      const wrapper = await mountStage()
      gen.streamedCode.value = 'const x = 1'
      await settle()
      expect(wrapper.findAll('.cs-thought')).toHaveLength(0)

      gen.streamedCode.value = ''
      gen.thinking.value = 'Second run'
      await settle()
      expect(wrapper.findAll('.cs-thought')).toHaveLength(1)
    })

    // It streams: without following the tail the user reads a stale first line while
    // the interesting part scrolls out of sight.
    it('follows the thought as it streams', async () => {
      const gen = useWidgetGeneration(WIDGET_ID)
      gen.thinking.value = 'One'
      const wrapper = await mountStage()
      await settle()

      const pane = wrapper.find('.cs-think-body').element
      Object.defineProperty(pane, 'scrollHeight', { value: 420, configurable: true })
      gen.thinking.value = 'One\nTwo\nThree'
      await settle()

      expect(pane.scrollTop).toBe(420)
    })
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
