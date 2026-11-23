// What a light/dark change does to a RUNNING widget document.
//
// The frame key used to embed the live colour mode, so the OS flipping a 'system'
// preference (sunset auto-dark: twice a day for anyone who uses it) destroyed and rebuilt
// EVERY widget on the workspace in one tick — outside the render queue, state gone, every
// box blank — and read as the whole app reloading itself. A mode the user CHOSE still
// rebuilds (an unmistakable re-skin, even for widgets that never subscribe to theme
// changes); a flip the OS made on its own is pushed live like any recolour.

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick, reactive, defineComponent, h } from 'vue'
import WidgetRuntime from '~/components/widgets/Runtime.vue'
import { __resetWidgetMountQueue } from '~/widgets/mountQueue'

const colorModeState = reactive({ value: 'light', preference: 'system', unknown: false, forced: false })
mockNuxtImport('useColorMode', () => () => colorModeState)

const clearSubs = vi.fn()
const postTheme = vi.fn()
vi.mock('~/composables/widgets/useWidgetBridge', () => ({
  useWidgetBridge: vi.fn(() => ({
    onMessage: vi.fn(),
    clearSubs,
    pauseData: vi.fn(),
    resumeData: vi.fn(),
    holdFrame: vi.fn(),
    postTheme,
    capture: vi.fn(),
    perfProbe: vi.fn(() => Promise.reject(new Error('not running'))),
    dispose: vi.fn(),
    awaitingContent: vi.fn(() => false)
  }))
}))
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: vi.fn(() => ({ ensureLoaded: vi.fn(), runtimeConnFor: vi.fn(() => null) }))
}))
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: vi.fn(() => ({ isAuthenticated: { value: true } }))
}))
vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: vi.fn(() => ({ openAuth: vi.fn() }))
}))

/** The colour push is debounced; this is past it. */
const PAST_DEBOUNCE_MS = 200

async function mountWidget(code = 'export function render(){}') {
  const wrapper = await mountSuspended(WidgetRuntime, { props: { code, widgetId: 'w-mode' } })
  const iframe = wrapper.find('iframe')
  expect(iframe.exists()).toBe(true)
  return { wrapper, frame: () => wrapper.find('iframe').element }
}

describe('WidgetRuntime — light/dark', () => {
  it('validation recolours a fixed-theme widget without reconstructing its iframe', async () => {
    colorModeState.value = 'light'
    colorModeState.preference = 'light'
    let runtime: { auditTheme: (dark: boolean) => void } | null = null
    const Host = defineComponent(() => () => h(WidgetRuntime, {
      code: 'export function render(){}', widgetId: 'audit',
      ref: value => { runtime = value as unknown as typeof runtime },
    }))
    const wrapper = await mountSuspended(Host)
    try {
      const iframe = wrapper.find('iframe').element
      ;(runtime as unknown as { auditTheme: (dark: boolean) => void }).auditTheme(true)
      await nextTick()
      expect(wrapper.find('iframe').element).toBe(iframe)
    } finally { wrapper.unmount() }
  })
  beforeEach(() => {
    vi.useFakeTimers()
    __resetWidgetMountQueue()
    colorModeState.value = 'light'
    colorModeState.preference = 'system'
    clearSubs.mockClear()
    postTheme.mockClear()
  })
  afterEach(() => { vi.useRealTimers() })

  it('keeps the running document when the OS flips a "system" preference, and pushes the palette live', async () => {
    const { wrapper, frame } = await mountWidget()
    const before = frame()

    // What @nuxtjs/color-mode's matchMedia listener does: the VALUE moves, the preference does not.
    colorModeState.value = 'dark'
    await nextTick()
    await vi.advanceTimersByTimeAsync(PAST_DEBOUNCE_MS)

    expect(frame()).toBe(before)
    expect(clearSubs).not.toHaveBeenCalled()
    expect(postTheme).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('survives the flip back as well', async () => {
    const { wrapper, frame } = await mountWidget()
    const before = frame()

    colorModeState.value = 'dark'
    await nextTick()
    await vi.advanceTimersByTimeAsync(PAST_DEBOUNCE_MS)
    colorModeState.value = 'light'
    await nextTick()
    await vi.advanceTimersByTimeAsync(PAST_DEBOUNCE_MS)

    expect(frame()).toBe(before)
    expect(postTheme).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('still rebuilds for a mode the user chose', async () => {
    const { wrapper, frame } = await mountWidget()
    const before = frame()

    // Appearance / the shortcut: the preference is written, then the module resolves the value.
    colorModeState.preference = 'dark'
    colorModeState.value = 'dark'
    await nextTick()

    expect(frame()).not.toBe(before)
    expect(clearSubs).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('rebuilds when the user returns to "system" and the OS scheme differs from the frame', async () => {
    colorModeState.preference = 'dark'
    colorModeState.value = 'dark'
    const { wrapper, frame } = await mountWidget()
    const before = frame()

    // dark -> system while the OS is light: the preference moves, and the value follows it.
    colorModeState.preference = 'system'
    colorModeState.value = 'light'
    await nextTick()

    expect(frame()).not.toBe(before)
    wrapper.unmount()
  })

  it('does not mistake a later OS flip for a choice made long ago', async () => {
    const { wrapper, frame } = await mountWidget()
    const before = frame()

    // A preference change that left the resolved mode where it was (system -> light while
    // the OS is light): nothing to rebuild, and nothing that should linger as "recent".
    colorModeState.preference = 'light'
    await nextTick()
    colorModeState.preference = 'system'
    await nextTick()
    await vi.advanceTimersByTimeAsync(5_000)

    colorModeState.value = 'dark'
    await nextTick()

    expect(frame()).toBe(before)
    wrapper.unmount()
  })

  it('a fixed light/dark preference is always a choice', async () => {
    colorModeState.preference = 'light'
    const { wrapper, frame } = await mountWidget()
    const before = frame()

    colorModeState.value = 'dark'
    await nextTick()

    expect(frame()).not.toBe(before)
    wrapper.unmount()
  })

  it('an edit after an OS flip boots in the current mode, and a later choice still rebuilds', async () => {
    const { wrapper, frame } = await mountWidget('export function render(){ /* v1 */ }')
    const first = frame()

    colorModeState.value = 'dark'
    await nextTick()
    expect(frame()).toBe(first)

    // The edit rebuilds the document — in dark, because that is what the app is now.
    await wrapper.setProps({ code: 'export function render(){ /* v2 */ }' })
    await nextTick()
    const second = frame()
    expect(second).not.toBe(first)

    // ...so choosing light afterwards is a real change of mode, not a key that stayed put.
    colorModeState.preference = 'light'
    colorModeState.value = 'light'
    await nextTick()
    expect(frame()).not.toBe(second)
    wrapper.unmount()
  })

  it('a new array of the same code is not a rebuild trigger (an OS flip must not ride on it)', async () => {
    const file = { path: 'index.js', code: 'export function render(){}' }
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: file.code, widgetId: 'w-same', files: [{ ...file }] }
    })
    const before = wrapper.find('iframe').element

    colorModeState.value = 'dark'
    await nextTick()
    // A parent re-deriving the file list: new identity, identical content.
    await wrapper.setProps({ files: [{ ...file }] })
    await nextTick()

    expect(wrapper.find('iframe').element).toBe(before)
    wrapper.unmount()
  })
})
