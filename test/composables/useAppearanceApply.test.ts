// @vitest-environment nuxt
//
// Exercises the STATEFUL side of useAppearance — the boot-time apply layer that the
// pure buildAppearanceCss/mergePrefs tests don't cover: it injects a <style> element
// and keeps it in sync with prefs, and __resetAppearanceApplyLayer() tears that
// singleton down (stops the watchers + removes the style). Uses the same
// mockNuxtImport('useColorMode') + mountSuspended pattern as the header tests.

import { describe, it, expect, beforeEach } from 'vitest'
import { reactive, nextTick, defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'

const colorModeState = reactive({ value: 'light', preference: 'system' })
mockNuxtImport('useColorMode', () => () => colorModeState)

import { useAppearance, __resetAppearanceApplyLayer } from '~/composables/settings/useAppearance'

let api: ReturnType<typeof useAppearance>
const Harness = defineComponent({
  setup() {
    api = useAppearance()
    return () => null
  }
})

const styleEl = () => document.getElementById('nexow-appearance')

describe('useAppearance apply layer lifecycle', () => {
  beforeEach(() => {
    __resetAppearanceApplyLayer()
    localStorage.clear()
  })

  it('injects a <style> element on init and keeps it in sync with prefs', async () => {
    await mountSuspended(Harness)
    expect(styleEl()).toBeTruthy()

    api.prefs.value.radius = 'lg' // non-default → emits --ui-radius
    await nextTick()
    expect(styleEl()!.textContent).toContain('--ui-radius')
  })

  it('__resetAppearanceApplyLayer removes the style and stops the watchers', async () => {
    await mountSuspended(Harness)
    api.prefs.value.radius = 'lg'
    await nextTick()
    expect(styleEl()).toBeTruthy()

    __resetAppearanceApplyLayer()
    expect(styleEl()).toBeNull()

    // The watchers are stopped: a further prefs change must NOT re-inject the style.
    api.prefs.value.radius = 'sm'
    await nextTick()
    expect(styleEl()).toBeNull()
  })

  it('toggles nexow-gradient-accent on <html> when a gradient accent is selected', async () => {
    await mountSuspended(Harness)
    api.prefs.value.themes.light.accent = { type: 'gradient', name: 'aurora' }
    await nextTick()
    expect(document.documentElement.classList.contains('nexow-gradient-accent')).toBe(true)
    expect(document.documentElement.dataset.nexowGradient).toBe('aurora')
    expect(styleEl()!.textContent).toContain('--nexow-accent-gradient')

    api.prefs.value.themes.light.accent = { type: 'palette', name: 'blue' }
    await nextTick()
    expect(document.documentElement.classList.contains('nexow-gradient-accent')).toBe(false)
    expect(document.documentElement.dataset.nexowGradient).toBeUndefined()
  })
})
