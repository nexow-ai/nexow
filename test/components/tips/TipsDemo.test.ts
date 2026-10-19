// The tip toast's "Try" host. Like the onboarding tour it BORROWS the workspace:
// a step may open a panel and switch its tab, and every exit (Got it, Esc,
// unmount, the tour taking over) must hand both back. These tests pin that, plus
// that aliases (the joke tips) play the real feature's demo with its copy.
//
// The spotlight has its own suite; here it is a stub that shows what it was given
// and fires the events the host wires up.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, computed, defineComponent, h, type PropType } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import TipsDemo from '~/components/tips/TipsDemo.vue'
import { emptyAnswers, type OnboardingAnswers, type PanelKey, type TourStop } from '~/onboarding/script'
import type { OnboardingPhase } from '~/composables/account/useOnboarding'
import type { LibraryPanelTab } from '~/composables/library/useWidgetLibrary'
import type { SettingsTab } from '~/composables/settings/useSettings'
import { useTipDemo } from '~/composables/ui-chrome/useTipDemo'

const phase = ref<OnboardingPhase>('idle')
const onboarding = {
  answers: ref<OnboardingAnswers>(emptyAnswers()),
  active: computed(() => phase.value !== 'idle')
}

const stage = {
  snapshot: vi.fn(),
  showOnly: vi.fn((_panel: PanelKey | undefined) => {}),
  closeAll: vi.fn(),
  restore: vi.fn()
}

const libraryTab = ref<LibraryPanelTab>('screens')
const openLibraryTab = vi.fn((tab: LibraryPanelTab) => { libraryTab.value = tab })
const settingsTab = ref<SettingsTab>('general')

mockNuxtImport('useOnboarding', () => () => onboarding)
mockNuxtImport('useOnboardingStage', () => () => stage)
mockNuxtImport('useWidgetLibrary', () => () => ({ libraryTab, openLibraryTab }))
mockNuxtImport('useSettings', () => () => ({ settingsTab }))

const SpotlightStub = defineComponent({
  name: 'AccountOnboardingSpotlight',
  props: {
    stop: { type: Object as PropType<TourStop>, required: true },
    index: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    title: { type: String, default: '' },
    body: { type: String, default: '' },
    finishLabel: { type: String, default: '' }
  },
  emits: ['next', 'back', 'skip'],
  setup(props, { emit }) {
    return () => h('div', {
      'class': 'spotlight-stub',
      'data-stop': props.stop.id,
      'data-index': String(props.index),
      'data-total': String(props.total),
      'data-title': props.title,
      'data-body': props.body,
      'data-finish': props.finishLabel
    }, [
      h('button', { class: 'sp-next', onClick: () => emit('next') }, 'next'),
      h('button', { class: 'sp-back', onClick: () => emit('back') }, 'back'),
      h('button', { class: 'sp-skip', onClick: () => emit('skip') }, 'skip')
    ])
  }
})

const live: VueWrapper[] = []

async function mount(): Promise<VueWrapper> {
  const wrapper = await mountSuspended(TipsDemo, { global: { stubs: { AccountOnboardingSpotlight: SpotlightStub } } })
  live.push(wrapper as unknown as VueWrapper)
  return wrapper as unknown as VueWrapper
}

const flush = async (wrapper: VueWrapper) => {
  await wrapper.vm.$nextTick()
  await wrapper.vm.$nextTick()
}

const spot = (wrapper: VueWrapper) => wrapper.find('.spotlight-stub')

beforeEach(() => {
  useTipDemo().close()
  phase.value = 'idle'
  libraryTab.value = 'screens'
  settingsTab.value = 'general'
  vi.clearAllMocks()
})

afterEach(() => {
  while (live.length) live.pop()!.unmount()
})

describe('TipsDemo', () => {
  it('renders nothing until a tip is tried', async () => {
    const wrapper = await mount()
    expect(spot(wrapper).exists()).toBe(false)
  })

  it("plays a tip's demo with the tip's title and the step's copy", async () => {
    const wrapper = await mount()
    useTipDemo().start('lockDashboard')
    await flush(wrapper)

    const el = spot(wrapper)
    expect(el.attributes('data-stop')).toBe('lock')
    expect(el.attributes('data-total')).toBe('1')
    expect(el.attributes('data-title')).toBe('Lock the dashboard')
    expect(el.attributes('data-body')).toContain('This is the lock.')
    expect(el.attributes('data-finish')).toBe('Got it')
    expect(stage.snapshot).toHaveBeenCalledTimes(1)
  })

  it('plays the real feature for a joke tip', async () => {
    const wrapper = await mount()
    expect(useTipDemo().start('coffeeBeforeCharts')).toBe(true)
    await flush(wrapper)
    expect(spot(wrapper).attributes('data-title')).toBe('Lock the dashboard')
  })

  it('refuses a tip with no demo', async () => {
    const wrapper = await mount()
    expect(useTipDemo().start('sandboxNoNetwork')).toBe(false)
    await flush(wrapper)
    expect(spot(wrapper).exists()).toBe(false)
    expect(stage.snapshot).not.toHaveBeenCalled()
  })

  it('opens the panel and tab a step needs, then hands both back', async () => {
    const wrapper = await mount()
    useTipDemo().start('hideWidgetOnCanvas')
    await flush(wrapper)
    // Step 1 points at a widget: nothing open, so nothing covers it.
    expect(stage.showOnly).toHaveBeenLastCalledWith(undefined)

    await spot(wrapper).find('.sp-next').trigger('click')
    await flush(wrapper)
    expect(spot(wrapper).attributes('data-stop')).toBe('find')
    expect(stage.showOnly).toHaveBeenLastCalledWith('library')
    expect(openLibraryTab).toHaveBeenCalledWith('on-canvas')
    expect(libraryTab.value).toBe('on-canvas')

    // Last step's Next is "Got it".
    await spot(wrapper).find('.sp-next').trigger('click')
    await flush(wrapper)
    expect(spot(wrapper).exists()).toBe(false)
    expect(stage.restore).toHaveBeenCalledTimes(1)
    expect(libraryTab.value).toBe('screens')
  })

  it('restores the settings tab when skipped', async () => {
    const wrapper = await mount()
    useTipDemo().start('shortcuts')
    await flush(wrapper)
    expect(stage.showOnly).toHaveBeenLastCalledWith('settings')
    expect(settingsTab.value).toBe('shortcuts')

    await spot(wrapper).find('.sp-skip').trigger('click')
    await flush(wrapper)
    expect(stage.restore).toHaveBeenCalledTimes(1)
    expect(settingsTab.value).toBe('general')
  })

  it('hands the chrome back when unmounted mid-demo', async () => {
    const wrapper = await mount()
    useTipDemo().start('shortcuts')
    await flush(wrapper)

    live.pop()!.unmount()
    expect(stage.restore).toHaveBeenCalledTimes(1)
    expect(settingsTab.value).toBe('general')
    expect(useTipDemo().active.value).toBe(false)
  })

  it('steps aside when the onboarding tour starts', async () => {
    const wrapper = await mount()
    useTipDemo().start('lockDashboard')
    await flush(wrapper)

    phase.value = 'tour'
    await flush(wrapper)
    expect(spot(wrapper).exists()).toBe(false)
    expect(stage.restore).toHaveBeenCalledTimes(1)
  })
})
