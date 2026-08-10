import { beforeEach, describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import LogTerminal from '~/components/widgets/LogTerminal.vue'
import type { WidgetLogEntry } from '~/widgets/db'
import { __resetLogTerminalSessions } from '~/composables/widgets/useLogTerminal'
import {
  __resetPersistedStateBindingsForTests,
  reloadPersistedBooleanState,
  reloadPersistedJsonState
} from '~/composables/ui-chrome/usePersistedState'

// The sandbox host is stubbed: no iframe may mount in this environment, and
// these cases are about the terminal's own behaviour, not the repl protocol.
type EvalReply = { ok: boolean; value: string; kind: string }
const run = vi.fn<(src: string) => Promise<EvalReply>>(async () => ({ ok: true, value: '42', kind: 'number' }))
const restart = vi.fn()

const stubs = {
  WidgetsTerminal: {
    template: '<div class="sandbox-host" />',
    props: ['widgetId', 'title'],
    setup: (_p: unknown, { expose }: { expose: (o: Record<string, unknown>) => void }) => {
      expose({ run, restart })
      return () => {}
    }
  }
}

function entry(level: WidgetLogEntry['level'], message: string, time: number): WidgetLogEntry {
  return { level, message, time }
}

async function mount(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(LogTerminal, {
    props: { entries: [], widgetId: 'w1', widgetTitle: 'Chart', versionId: 'v1', ...props },
    global: { stubs }
  })
  // Let onMounted's banner + "starting" land before each case inspects rows.
  await wrapper.vm.$nextTick()
  return wrapper
}

/** Mark the sandbox ready so commands are actually dispatched. */
async function ready(wrapper: VueWrapper) {
  await (wrapper.vm as unknown as { onSandboxReady: () => Promise<void> }).onSandboxReady?.()
  await wrapper.vm.$nextTick()
  // Becoming ready probes the live ctx keys (so `help` can't go stale), which is
  // itself a run() — drop it so cases only see the commands they issue.
  run.mockClear()
}

async function type(wrapper: VueWrapper, text: string) {
  const input = wrapper.find('textarea')
  await input.setValue(text)
  return input
}

const rowTexts = (wrapper: VueWrapper) => wrapper.findAll('.tl-row .tl-text').map((r) => r.text())

describe('LogTerminal', () => {
  beforeEach(() => {
    __resetLogTerminalSessions()
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
    reloadPersistedBooleanState('nexow-widget-log-crt', true)
    // The command ring is one global useState shared for the whole file.
    reloadPersistedJsonState<string[]>('nexow-widget-terminal-history', () => [])
    run.mockClear()
    restart.mockClear()
    run.mockImplementation(async () => ({ ok: true, value: '42', kind: 'number' }))
  })

  it('greets and reports that the sandbox is starting', async () => {
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('x-terminal')
    expect(text).toContain('Chart')
    expect(text).toContain('Starting sandbox')
  })

  it('renders the widget console with a terminal gutter', async () => {
    const wrapper = await mount({
      entries: [entry('log', 'hello', 1000), entry('warn', 'careful', 2000), entry('error', 'boom', 3000)]
    })
    const texts = rowTexts(wrapper)
    expect(texts).toContain('hello')
    // warn/error rows carry an sr-only level prefix, so colour is never the only
    // signal — hence contains rather than equals.
    expect(texts.some((t) => t === 'Warning: careful')).toBe(true)
    expect(texts.some((t) => t === 'Error: boom')).toBe(true)
    expect(wrapper.find('.tl-row--warn').exists()).toBe(true)
    expect(wrapper.find('.tl-row--error').exists()).toBe(true)
  })

  it('interleaves console lines and session lines chronologically', async () => {
    // Session lines are stamped with Date.now(), so host entries dated in the
    // past must sort ahead of the banner the terminal just printed.
    const wrapper = await mount({ entries: [entry('log', 'early', 1000)] })
    const texts = rowTexts(wrapper)
    expect(texts[0]).toBe('early')
    expect(texts.at(-1)).toContain('Starting sandbox')
  })

  it('keeps session lines when the host log is replaced wholesale', async () => {
    // hydrateFor() swaps the whole array on a version switch; the transcript is a
    // separate list precisely so that cannot drop it.
    const wrapper = await mount({ entries: [entry('log', 'first', 1000)] })
    await wrapper.setProps({ entries: [entry('log', 'second', 5000)] })
    const texts = rowTexts(wrapper)
    expect(texts).not.toContain('first')
    expect(texts).toContain('second')
    expect(texts.some((t) => t.includes('Starting sandbox'))).toBe(true)
  })

  it('echoes a command and prints its result', async () => {
    const wrapper = await mount()
    await ready(wrapper)
    await type(wrapper, '1 + 1')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith('1 + 1'))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.tl-row--input').text()).toContain('1 + 1')
    expect(wrapper.find('.tl-row--result').text()).toContain('42')
  })

  it('marks a failed command as a throw', async () => {
    run.mockImplementation(async () => ({ ok: false, value: 'ReferenceError: nope', kind: 'error' }))
    const wrapper = await mount()
    await ready(wrapper)
    await type(wrapper, 'nope')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.tl-row--throw').exists()).toBe(true))
    expect(wrapper.find('.tl-row--throw').text()).toContain('ReferenceError')
  })

  it('says so when the sandbox never came up', async () => {
    const wrapper = await mount()
    await type(wrapper, '1 + 1')
    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(run).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Sandbox unavailable')
  })

  it('handles help locally, without touching the sandbox', async () => {
    const wrapper = await mount()
    await ready(wrapper)
    run.mockClear()
    await type(wrapper, 'help')
    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(run).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('widget sandbox')
    expect(wrapper.text()).toContain('Type a JS expression')
    expect(wrapper.text()).toContain('COMMANDS')
    expect(wrapper.text()).toContain('help')
    expect(wrapper.text()).toContain('clear')
    expect(wrapper.text()).toContain('CTX')
  })

  it('treats a call as JavaScript, not a builtin', async () => {
    const wrapper = await mount()
    await ready(wrapper)
    run.mockClear()
    await type(wrapper, 'help()')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith('help()'))
  })

  it('clear empties the transcript and asks the host to drop the log', async () => {
    const wrapper = await mount({ entries: [entry('log', 'hello', 1000)] })
    await type(wrapper, 'clear')
    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('clear')).toHaveLength(1)
    expect(rowTexts(wrapper)).not.toContain('Starting sandbox…')
  })

  it('history reports an empty ring, and builtins never enter it', async () => {
    const wrapper = await mount()
    await type(wrapper, 'history')
    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('No commands yet.')
  })

  it('history lists the expressions that were run', async () => {
    const wrapper = await mount()
    await ready(wrapper)
    await type(wrapper, 'ctx.state')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => expect(run).toHaveBeenCalled())

    await type(wrapper, 'history')
    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('1  ctx.state')
  })

  it('reload restarts the sandbox', async () => {
    const wrapper = await mount()
    await ready(wrapper)
    await type(wrapper, 'reload')
    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(restart).toHaveBeenCalled()
    expect(wrapper.text()).toContain('Restarting the sandbox')
  })

  it('reports the active version', async () => {
    const wrapper = await mount()
    await type(wrapper, 'version')
    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('v1')
  })

  it('does not submit on Shift+Enter or on an unfinished expression', async () => {
    const wrapper = await mount()
    await ready(wrapper)
    const input = await type(wrapper, '{a: 1}')
    await input.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(run).not.toHaveBeenCalled()

    await type(wrapper, '{a: 1')
    await input.trigger('keydown', { key: 'Enter' })
    expect(run).not.toHaveBeenCalled()
  })

  it('submits unfinished input anyway on Ctrl+Enter', async () => {
    const wrapper = await mount()
    await ready(wrapper)
    const input = await type(wrapper, '{a: 1')
    await input.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith('{a: 1'))
  })

  it('recalls previous commands with the arrow keys', async () => {
    const wrapper = await mount()
    await ready(wrapper)
    const input = await type(wrapper, 'ctx.state')
    await input.trigger('keydown', { key: 'Enter' })
    await vi.waitFor(() => expect(run).toHaveBeenCalled())

    await input.trigger('keydown', { key: 'ArrowUp' })
    expect((input.element as HTMLTextAreaElement).value).toBe('ctx.state')
    await input.trigger('keydown', { key: 'ArrowDown' })
    expect((input.element as HTMLTextAreaElement).value).toBe('')
  })

  it('clears the draft on Escape without letting it reach the panel', async () => {
    const wrapper = await mount()
    const input = await type(wrapper, 'half typed')
    await input.trigger('keydown', { key: 'Escape' })
    expect((input.element as HTMLTextAreaElement).value).toBe('')
  })

  it('tells the user to reload when the widget code changes', async () => {
    // Restarting automatically would silently wipe whatever the session built up.
    const wrapper = await mount()
    await ready(wrapper)
    restart.mockClear()
    await wrapper.setProps({ versionId: 'v2' })
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Type reload to restart')
    expect(restart).not.toHaveBeenCalled()
  })

  it('copies the transcript with terminal prefixes', async () => {
    const writeText = vi.fn(async (_text: string) => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const wrapper = await mount({ entries: [entry('log', 'hello', 1000)] })
    await ready(wrapper)
    await type(wrapper, 'ctx.state')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => expect(run).toHaveBeenCalled())
    await wrapper.vm.$nextTick()

    const copy = wrapper.findAll('button').find((b) => b.attributes('aria-label') === 'Copy logs')!
    await copy.trigger('click')
    const text = writeText.mock.calls[0]![0] as string
    expect(text).toContain('[log] hello')
    expect(text).toContain('$ ctx.state')
    expect(text).toContain('< 42')
    vi.unstubAllGlobals()
  })

  it('exposes the scrollback as a log region that never auto-announces', async () => {
    // role="log" implies aria-live polite, which a widget in a render loop would
    // turn into a flood; only the answer to what you typed is announced.
    const wrapper = await mount()
    const region = wrapper.find('[role="log"]')
    expect(region.exists()).toBe(true)
    expect(region.attributes('aria-live')).toBe('off')
    expect(wrapper.find('p.sr-only[aria-live="polite"]').exists()).toBe(true)
  })
})
