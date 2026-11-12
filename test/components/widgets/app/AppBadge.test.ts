// The APP chip (it leads the widget's builder footer). Shown only for widgets the shared app-state map says are apps
// (written where the active version is read), wearing the head's last-known state until
// the status route answers, and its one action opens the Backend tab.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AppBadge from '~/components/widgets/app/AppBadge.vue'
import { useWidgetAppState } from '~/composables/widgets/useWidgetAppState'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetView } from '~/composables/widgets/useWidgetView'

const EN = JSON.parse(readFileSync(join(process.cwd(), 'i18n/locales/en/widget.json'), 'utf8')).widget.app

const dbState = { app: undefined as Record<string, unknown> | undefined }
vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async (id: string) => ({ id, lineage: { id: 'lin-1' }, app: dbState.app }))
}))

const appMock = {
  target: ref<'canonical' | 'own'>('canonical'),
  loaded: ref(false),
  status: computed(() => 'live'),
  load: vi.fn(async () => { appMock.loaded.value = true })
}
vi.mock('~/composables/widgets/useWidgetApp', () => ({ useWidgetApp: () => appMock }))

const stubs = {
  UPopover: {
    name: 'UPopover',
    props: ['content', 'ui'],
    emits: ['update:open'],
    template: '<div class="popover"><slot /><div class="pop-content"><slot name="content" /></div>'
      + '<button class="open-pop" @click="$emit(\'update:open\', true)">open</button></div>'
  }
}

async function mount(props: Record<string, unknown> = {}) {
  const w = await mountSuspended(AppBadge, { props: { widgetId: 'w1', ...props }, global: { stubs } })
  await flushPromises()
  return w
}

beforeEach(() => {
  useWidgetAppState().value = {}
  dbState.app = undefined
  appMock.loaded.value = false
  appMock.target.value = 'canonical'
  appMock.load.mockClear()
})

describe('WidgetsAppBadge', () => {
  it('renders nothing for an ordinary widget', async () => {
    const w = await mount()
    expect(w.find('.app-badge').exists()).toBe(false)
  })

  it('appears for an app widget wearing the head\'s last-known state', async () => {
    useWidgetAppState().value = { w1: { isApp: true } }
    dbState.app = { target: 'own', status: { state: 'paused', at: 1 } }
    const w = await mount()
    const chip = w.find('.app-badge')
    expect(chip.exists()).toBe(true)
    expect(chip.attributes('data-state')).toBe('paused')
    expect(chip.text()).toContain(EN.badge)
    expect(w.find('.pop-content').text()).toContain(EN.target.own)
  })

  it('opening the popover loads the live status and shows it', async () => {
    useWidgetAppState().value = { w1: { isApp: true } }
    const w = await mount()
    expect(w.find('.app-badge').attributes('data-state')).toBe('none')
    await w.find('.open-pop').trigger('click')
    await flushPromises()
    expect(appMock.load).toHaveBeenCalled()
    expect(w.find('.app-badge').attributes('data-state')).toBe('live')
    expect(w.find('.pop-content').text()).toContain(EN.status.live)
  })

  it('"Open Backend tab" lands the widget on the Backend editor tab', async () => {
    useWidgetAppState().value = { w1: { isApp: true } }
    const w = await mount()
    const btn = w.findAll('button').find((b) => b.text().trim() === EN.openBackend)!
    await btn.trigger('click')
    expect(useWidgetEditorTab().get('w1')).toBe('backend')
    expect(useWidgetView().get('w1')).toBe('prompt')
  })

  // From the footer along the widget's bottom edge it opens upward, and it reports its
  // open state so the hover-only bar can hold itself up while the popover is read.
  it('opens toward the side it is told and reports open state', async () => {
    useWidgetAppState().value = { w1: { isApp: true } }
    const w = await mount({ side: 'top' })
    const pop = w.findComponent({ name: 'UPopover' })
    expect(pop.props('content')).toMatchObject({ side: 'top' })
    await w.find('.open-pop').trigger('click')
    expect(w.emitted('update:open')?.[0]).toEqual([true])
  })
})
