// The edit half of the Links tab. What it really guards:
//
//   * ONE GENERATION PER CLICK. `generating` only flips once the stream opens, and
//     the auto-title step runs BEFORE that — a button gated on `generating` alone
//     would accept a second click during the gap and bill two generations.
//   * AUTO-NAMING IS FIRST-PROMPT-ONLY. Re-prompting an existing link must not
//     rename it out from under the user.
//   * THE DRAFT FOLLOWS THE LINK. Restoring a version or switching links while a
//     hand-edit sits in the editor has to resync, or the next Save writes the code
//     the user was looking at BEFORE the switch.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksTabEditor from '~/components/links/LinksTabEditor.vue'
import type { Link } from '~/widgets/db/linkDb'

const linksArr = ref<Link[]>([])
const generating = ref(false)
const streamedCode = ref('')
const error = ref<string | null>(null)

const api = {
  links: linksArr,
  generating,
  streamedCode,
  error,
  generate: vi.fn(async () => true),
  generateTitle: vi.fn(async () => 'Synced symbol'),
  rename: vi.fn(async () => {}),
  restore: vi.fn(async () => {}),
  saveCode: vi.fn(async () => true),
  updateCurrent: vi.fn(async () => true),
  toggle: vi.fn(),
  setBidirectional: vi.fn(),
  cancel: vi.fn()
}
vi.mock('~/composables/links/useLinks', () => ({ useLinks: () => api }))
// Stands in for the old `siblings` prop — matches the w1/w2 pair below so the
// "other endpoint" title lookup resolves the same way.
// Mirrors the real composable: it enumerates the widgets you could wire WITH, so it
// never resolves the widget the tab is open on (w1) — that title arrives as a prop.
vi.mock('~/composables/links/useLinkableWidgets', () => ({
  useLinkableWidgets: () => ({ titleFor: (id: string) => ({ w2: 'Ticker' } as Record<string, string>)[id] })
}))

const logEntries = ref<{ level: string, text: string }[]>([])
const clearLogs = vi.fn()
vi.mock('~/composables/links/useLinkLogs', () => ({
  useLinkLogs: () => ({ get: () => logEntries.value, clear: clearLogs })
}))

// Endpoint code decides the "these widgets don't speak events yet" advisory.
const records = new Map<string, { versions: { id: string, code: string, files?: { path: string, code: string }[] }[], activeVersionId: string }>()
vi.mock('~/widgets/db', () => ({ getWidgetRecord: vi.fn(async (id: string) => records.get(id) ?? null) }))

const stubs = {
  CodeTab: true,
  WidgetsVersionHistory: true,
  WidgetsLogPanel: true,
  CodeBlock: true,
  LinksWaitingAscii: { template: '<div data-testid="waiting-ascii" />' }
}

function rec(code: string) {
  return { versions: [{ id: 'v1', code }], activeVersionId: 'v1' }
}

function link(over: Partial<Link> = {}): Link {
  return {
    id: 'L1',
    title: 'My link',
    sourceWidgetId: 'w1',
    targetWidgetId: 'w2',
    bidirectional: false,
    enabled: true,
    versions: [],
    activeVersionId: null,
    ...over
  } as Link
}

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(LinksTabEditor, {
    props: { linkId: 'L1', widgetId: 'w1', widgetTitle: 'Chart', ...props },
    global: { stubs }
  })
}

const generateButton = (w: Awaited<ReturnType<typeof mount>>) =>
  w.findAll('button').find(b => /Generate|Regenerate/.test(b.text()))!

beforeEach(() => {
  linksArr.value = [link()]
  generating.value = false
  streamedCode.value = ''
  error.value = null
  logEntries.value = []
  records.clear()
  vi.clearAllMocks()
})

describe('LinksTabEditor', () => {
  it('heads the editor with the link and where it points', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('My link')
    expect(wrapper.text()).toContain('→ Ticker')
  })

  it('goes back to the list', async () => {
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Back to wires"]').trigger('click')

    expect(wrapper.emitted('back')).toHaveLength(1)
  })

  it('renames the link inline', async () => {
    const wrapper = await mount()
    wrapper.findComponent({ name: 'UiEditableLabel' }).vm.$emit('update:modelValue', 'Renamed')

    expect(api.rename).toHaveBeenCalledWith('L1', 'Renamed')
  })

  describe('generating', () => {
    it('will not fire on an empty prompt', async () => {
      const wrapper = await mount()

      expect(generateButton(wrapper).attributes('disabled')).toBeDefined()
      await generateButton(wrapper).trigger('click')
      expect(api.generate).not.toHaveBeenCalled()
    })

    it('generates the link and hands control back to the host', async () => {
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('sync the symbol')
      await generateButton(wrapper).trigger('click')
      await vi.waitFor(() => expect(wrapper.emitted('generated')).toHaveLength(1))

      expect(api.generate).toHaveBeenCalledWith('L1', 'sync the symbol')
      // Prompt is cleared so the next one starts fresh.
      expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('')
    })

    // A link with no versions has never been described, so its title is still a
    // placeholder — name it from what the user just asked for.
    it('auto-names a never-generated link from its first prompt', async () => {
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('sync the symbol')
      await generateButton(wrapper).trigger('click')
      await vi.waitFor(() => expect(api.generate).toHaveBeenCalled())

      expect(api.generateTitle).toHaveBeenCalledWith('sync the symbol')
      expect(api.rename).toHaveBeenCalledWith('L1', 'Synced symbol')
    })

    it('leaves the name alone when re-prompting an existing link', async () => {
      linksArr.value = [link({ versions: [{ id: 'v1', code: 'CODE' }] as Link['versions'], activeVersionId: 'v1' })]
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('now also sync the timeframe')
      await generateButton(wrapper).trigger('click')
      await vi.waitFor(() => expect(api.generate).toHaveBeenCalled())

      expect(api.generateTitle).not.toHaveBeenCalled()
      expect(api.rename).not.toHaveBeenCalled()
    })

    // The gap between the click and `generating` flipping is the whole reason
    // `submitting` exists — two clicks in it would bill two generations.
    it('ignores a second click while the first is still in flight', async () => {
      let release!: () => void
      api.generate.mockImplementationOnce(() => new Promise<boolean>((res) => {
        release = () => res(true)
      }))
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('sync')

      await generateButton(wrapper).trigger('click')
      await generateButton(wrapper).trigger('click')
      release()
      await vi.waitFor(() => expect(wrapper.emitted('generated')).toHaveLength(1))

      expect(api.generate).toHaveBeenCalledTimes(1)
    })

    it('keeps the prompt when generation fails', async () => {
      api.generate.mockResolvedValueOnce(false)
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('sync')
      await generateButton(wrapper).trigger('click')
      await vi.waitFor(() => expect(api.generate).toHaveBeenCalled())

      expect(wrapper.emitted('generated')).toBeUndefined()
      expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('sync')
    })

    it('offers Stop and shows the stream while generating', async () => {
      generating.value = true
      streamedCode.value = 'export function link() {}'
      const wrapper = await mount()

      expect(wrapper.find('[data-testid="waiting-ascii"]').exists()).toBe(false)
      expect(wrapper.findComponent({ name: 'CodeBlock' }).props('code')).toBe('export function link() {}')
      await wrapper.findAll('button').find(b => b.text().includes('Stop'))!.trigger('click')
      expect(api.cancel).toHaveBeenCalled()
    })

    it('shows waiting ASCII art before any stream chunk arrives', async () => {
      generating.value = true
      streamedCode.value = ''
      const wrapper = await mount()

      expect(wrapper.find('[data-testid="waiting-ascii"]').exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'CodeBlock' }).exists()).toBe(false)
      expect(wrapper.text()).not.toContain('// Generating')
    })

    it('offers Regenerate once a version exists', async () => {
      linksArr.value = [link({ versions: [{ id: 'v1', code: 'CODE' }] as Link['versions'], activeVersionId: 'v1' })]
      const wrapper = await mount()

      expect(generateButton(wrapper).text()).toContain('Regenerate')
    })

    it('surfaces a generation error', async () => {
      error.value = 'Model refused'
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Model refused')
    })
  })

  // The advisory exists because a wire between two widgets that never call
  // ctx.emit/ctx.on generates fine and then does nothing at runtime. It is checked per
  // DIRECTION: the source has to emit, the target has to react, and those are different
  // fixes on different widgets — so the message has to name which is which.
  describe('the endpoint advisory', () => {
    it('names the target when it never reacts', async () => {
      records.set('w1', rec('ctx.emit("symbol", s)'))
      records.set('w2', rec('render()'))
      const wrapper = await mount()

      await vi.waitFor(() => expect(wrapper.text()).toContain('Ticker never reacts to events'))
      expect(wrapper.text()).not.toContain('never emits events')
    })

    it('names the source when it never emits', async () => {
      records.set('w1', rec('render()'))
      records.set('w2', rec('ctx.on("symbol", f)'))
      const wrapper = await mount()

      await vi.waitFor(() => expect(wrapper.text()).toContain('Chart never emits events'))
      expect(wrapper.text()).not.toContain('never reacts to events')
    })

    // A one-way wire asks nothing of the target's emit() or the source's on(), so
    // neither absence is worth a warning.
    it('does not ask a one-way wire for the reverse direction', async () => {
      records.set('w1', rec('ctx.emit("symbol", s)'))
      records.set('w2', rec('ctx.on("symbol", f)'))
      const wrapper = await mount()

      await vi.waitFor(() => expect(wrapper.text()).not.toContain('never emits events'))
      expect(wrapper.text()).not.toContain('never reacts to events')
    })

    it('asks a two-way wire for both directions on both widgets', async () => {
      linksArr.value = [link({ bidirectional: true })]
      records.set('w1', rec('ctx.emit("symbol", s)'))
      records.set('w2', rec('ctx.on("symbol", f)'))
      const wrapper = await mount()

      await vi.waitFor(() => expect(wrapper.text()).toContain('Chart never reacts to events'))
      expect(wrapper.text()).toContain('Ticker never emits events')
    })

    // A widget with no record at all is a broken wire, not an unwired one — the
    // advisory would be misleading.
    it('stays quiet when an endpoint has no record at all', async () => {
      records.set('w1', rec('render()'))
      const wrapper = await mount()

      await vi.waitFor(() => expect(wrapper.text()).not.toContain('never emits events'))
      expect(wrapper.text()).not.toContain('never reacts to events')
    })

    // An unbuilt widget is empty, not unwired; the empty-widget state already says so.
    it('stays quiet for an endpoint that has no code yet', async () => {
      records.set('w1', rec(''))
      records.set('w2', rec(''))
      const wrapper = await mount()

      await vi.waitFor(() => expect(wrapper.text()).not.toContain('never emits events'))
      expect(wrapper.text()).not.toContain('never reacts to events')
    })

    // The builder writes widgets as small modules: the bus calls usually live in a
    // sub-module, and `version.code` is index.js alone. Reading only that called a
    // perfectly wired widget silent.
    it('reads every file of a multi-file widget, not just the entry', async () => {
      records.set('w1', {
        versions: [{ id: 'v1', code: 'import "./lib/ui.js"', files: [
          { path: 'index.js', code: 'import { mount } from "./lib/ui.js"' },
          { path: 'lib/ui.js', code: 'ctx.emit("symbol", s)' }
        ] }],
        activeVersionId: 'v1'
      })
      records.set('w2', rec('ctx.on("symbol", f)'))
      const wrapper = await mount()

      // Let the (async) record reads settle before asserting an absence.
      await new Promise((r) => setTimeout(r, 20))
      expect(wrapper.text()).not.toContain('never emits events')
    })

    // Both widgets speak the bus and the wire is generated, but they disagree on the
    // topic NAME — correct code that will never fire, which nothing else would say.
    it('names a topic the wire sends that the target never listens for', async () => {
      linksArr.value = [link({
        versions: [{ id: 'lv1', prompt: 'p', code: 'export function connect(ctx){ ctx.fromA("symbol", s => ctx.toB("symbol", s)) }', createdAt: 0 }],
        activeVersionId: 'lv1'
      } as Partial<Link>)]
      records.set('w1', rec('ctx.emit("symbol", s)'))
      records.set('w2', rec('ctx.on("ticker", f)'))
      const wrapper = await mount()

      await vi.waitFor(() => expect(wrapper.text()).toContain('This wire sends “symbol” to Ticker, but Ticker only listens for ticker'))
    })

    it('names a topic the wire waits for that the source never emits', async () => {
      linksArr.value = [link({
        versions: [{ id: 'lv1', prompt: 'p', code: 'export function connect(ctx){ ctx.fromA("symbol", s => ctx.toB("ticker", s)) }', createdAt: 0 }],
        activeVersionId: 'lv1'
      } as Partial<Link>)]
      records.set('w1', rec('ctx.emit("pair", s)'))
      records.set('w2', rec('ctx.on("ticker", f)'))
      const wrapper = await mount()

      await vi.waitFor(() => expect(wrapper.text()).toContain('This wire waits for “symbol” from Chart, but Chart only emits pair'))
      expect(wrapper.text()).not.toContain('only listens for')
    })
  })

  describe('code and history', () => {
    it('loads the active version into the editor', async () => {
      linksArr.value = [link({
        versions: [{ id: 'v1', code: 'OLD' }, { id: 'v2', code: 'CURRENT' }] as Link['versions'],
        activeVersionId: 'v2'
      })]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'CodeTab' }).props('modelValue')).toBe('CURRENT')
      expect(wrapper.findComponent({ name: 'CodeTab' }).props('isModified')).toBe(false)
    })

    it('shows the history newest-first', async () => {
      linksArr.value = [link({
        versions: [{ id: 'v1', code: 'A' }, { id: 'v2', code: 'B' }] as Link['versions'],
        activeVersionId: 'v2'
      })]
      const wrapper = await mount()

      const history = wrapper.findComponent({ name: 'WidgetsVersionHistory' })
      expect((history.props('history') as { id: string }[]).map(v => v.id)).toEqual(['v2', 'v1'])
      expect(history.props('activeVersionId')).toBe('v2')
    })

    it('marks a hand-edit as modified', async () => {
      linksArr.value = [link({ versions: [{ id: 'v1', code: 'CURRENT' }] as Link['versions'], activeVersionId: 'v1' })]
      const wrapper = await mount()

      wrapper.findComponent({ name: 'CodeTab' }).vm.$emit('update:modelValue', 'EDITED')
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'CodeTab' }).props('isModified')).toBe(true)
    })

    it.each([
      ['save', 'saveCode'],
      ['update-current', 'updateCurrent']
    ] as const)('%s writes the draft back', async (event, method) => {
      linksArr.value = [link({ versions: [{ id: 'v1', code: 'CURRENT' }] as Link['versions'], activeVersionId: 'v1' })]
      const wrapper = await mount()
      const code = wrapper.findComponent({ name: 'CodeTab' })

      code.vm.$emit('update:modelValue', 'EDITED')
      await wrapper.vm.$nextTick()
      code.vm.$emit(event)
      await vi.waitFor(() => expect(api[method]).toHaveBeenCalledWith('L1', 'EDITED'))
    })

    it('cancel throws the hand-edit away', async () => {
      linksArr.value = [link({ versions: [{ id: 'v1', code: 'CURRENT' }] as Link['versions'], activeVersionId: 'v1' })]
      const wrapper = await mount()
      const code = wrapper.findComponent({ name: 'CodeTab' })

      code.vm.$emit('update:modelValue', 'EDITED')
      await wrapper.vm.$nextTick()
      code.vm.$emit('cancel')
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'CodeTab' }).props('modelValue')).toBe('CURRENT')
    })

    // Restore rewrites which version is active; a stale draft left in the editor
    // would overwrite the restored code on the next Save.
    it('resyncs the draft after restoring a version', async () => {
      linksArr.value = [link({
        versions: [{ id: 'v1', code: 'OLD' }, { id: 'v2', code: 'NEW' }] as Link['versions'],
        activeVersionId: 'v2'
      })]
      api.restore.mockImplementationOnce(async () => {
        linksArr.value = [link({
          versions: [{ id: 'v1', code: 'OLD' }, { id: 'v2', code: 'NEW' }] as Link['versions'],
          activeVersionId: 'v1'
        })]
      })
      const wrapper = await mount()

      wrapper.findComponent({ name: 'WidgetsVersionHistory' }).vm.$emit('restore', 'v1')
      await vi.waitFor(() => {
        expect(wrapper.findComponent({ name: 'CodeTab' }).props('modelValue')).toBe('OLD')
      })
    })

    // Switching links without resetting would carry the previous link's prompt and
    // draft into an unrelated link.
    it('re-inits when the edited link changes', async () => {
      linksArr.value = [
        link({ id: 'L1', versions: [{ id: 'v1', code: 'FIRST' }] as Link['versions'], activeVersionId: 'v1' }),
        link({ id: 'L2', versions: [{ id: 'v9', code: 'SECOND' }] as Link['versions'], activeVersionId: 'v9' })
      ]
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('leftover prompt')

      await wrapper.setProps({ linkId: 'L2' })

      expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('')
      expect(wrapper.findComponent({ name: 'CodeTab' }).props('modelValue')).toBe('SECOND')
    })
  })

  describe('the logs tab', () => {
    it('switches to the runtime logs and back', async () => {
      logEntries.value = [{ level: 'log', text: 'tick' }]
      const wrapper = await mount()

      await wrapper.findAll('button').find(b => b.text() === 'Logs')!.trigger('click')
      expect(wrapper.findComponent({ name: 'WidgetsLogPanel' }).props('entries')).toEqual(logEntries.value)
      expect(wrapper.findComponent({ name: 'CodeTab' }).exists()).toBe(false)

      await wrapper.findAll('button').find(b => b.text() === 'Code')!.trigger('click')
      expect(wrapper.findComponent({ name: 'CodeTab' }).exists()).toBe(true)
    })

    it('clears this link\'s logs only', async () => {
      logEntries.value = [{ level: 'error', text: 'boom' }]
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text() === 'Logs')!.trigger('click')

      wrapper.findComponent({ name: 'WidgetsLogPanel' }).vm.$emit('clear')
      expect(clearLogs).toHaveBeenCalledWith('L1')
    })

    // The chip is how a silently-failing link gets noticed without opening the tab.
    it('chips the Logs button when there are errors', async () => {
      logEntries.value = [{ level: 'error', text: 'boom' }, { level: 'log', text: 'ok' }]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'UChip' }).props('show')).toBe(true)
    })

    it('leaves the chip off when the logs are clean', async () => {
      logEntries.value = [{ level: 'log', text: 'ok' }]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'UChip' }).props('show')).toBe(false)
    })
  })

  describe('direction and enablement', () => {
    it('flips the link to two-way', async () => {
      const wrapper = await mount()
      wrapper.findAllComponents({ name: 'USwitch' })[0]!.vm.$emit('update:modelValue', true)

      expect(api.setBidirectional).toHaveBeenCalledWith('L1', true)
    })

    it('disables the link', async () => {
      const wrapper = await mount()
      wrapper.findAllComponents({ name: 'USwitch' })[1]!.vm.$emit('update:modelValue', false)

      expect(api.toggle).toHaveBeenCalledWith('L1', false)
    })
  })

  // A link deleted from the list while its editor is open leaves `editing` null;
  // the header just has nothing to show rather than throwing.
  // An unknown id means the link was deleted somewhere else (the list behind this view,
  // or another tab). It used to render the whole editor anyway — and generate() no-ops
  // on a missing link, so the prompt box took a sentence and answered with nothing.
  it('says the link is gone instead of offering a prompt that cannot run', async () => {
    const wrapper = await mount({ linkId: 'gone' })

    expect(wrapper.findComponent({ name: 'UiEditableLabel' }).exists()).toBe(false)
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.text()).toContain('no longer exists')
  })

  it('offers a way back to the list from the gone state', async () => {
    const wrapper = await mount({ linkId: 'gone' })
    const back = wrapper.findAllComponents({ name: 'UButton' }).find((b) => b.props('label') === 'Back to wires')!
    await back.trigger('click')

    expect(wrapper.emitted('back')).toHaveLength(1)
  })
})
