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
import { setPremiumUi, PREMIUM_UI_CACHE_KEY } from '~/billing/premiumTier'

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
    setPremiumUi(false)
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
    // Gradients are a Supporter feature (the "second accent colour" on the plans
    // card), so the apply layer only paints one for an entitled account.
    setPremiumUi(true)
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

  it('toggles nexow-rgb-accent on <html> when RGB mode is on', async () => {
    setPremiumUi(true)
    await mountSuspended(Harness)
    api.prefs.value.rgbMode = true
    await nextTick()
    expect(document.documentElement.classList.contains('nexow-rgb-accent')).toBe(true)
    expect(document.documentElement.classList.contains('nexow-gradient-accent')).toBe(true)
    expect(styleEl()!.textContent).toContain('@keyframes nexow-rgb-hue')

    api.prefs.value.rgbMode = false
    await nextTick()
    expect(document.documentElement.classList.contains('nexow-rgb-accent')).toBe(false)
  })
})

// The apply layer is where prefs become pixels, so it's also where the premium
// gate has to bite — including for looks that arrive from outside the editor
// (an installed marketplace theme, an imported bundle).
describe('useAppearance premium gating', () => {
  beforeEach(() => {
    __resetAppearanceApplyLayer()
    localStorage.clear()
    setPremiumUi(false)
  })

  it('effectivePrefs hides premium fields from an unentitled account', async () => {
    await mountSuspended(Harness)
    api.prefs.value.canvasPattern = 'crosshatch'
    api.prefs.value.canvasAurora = true
    api.prefs.value.brandLogo = 'https://cdn.example.com/logo.png'
    await nextTick()

    expect(api.effectivePrefs.value.canvasPattern).toBe('dots')
    expect(api.effectivePrefs.value.canvasAurora).toBe(false)
    expect(api.effectivePrefs.value.brandLogo).toBeNull()
    // The saved prefs are untouched — this is a render-time downgrade only.
    expect(api.prefs.value.canvasPattern).toBe('crosshatch')
    expect(api.prefs.value.brandLogo).toBe('https://cdn.example.com/logo.png')
  })

  it('reveals the same fields the moment the plan entitles them', async () => {
    await mountSuspended(Harness)
    api.prefs.value.canvasPattern = 'noise'
    api.prefs.value.canvasAurora = true
    await nextTick()
    expect(api.effectivePrefs.value.canvasPattern).toBe('dots')

    setPremiumUi(true)
    await nextTick()
    expect(api.effectivePrefs.value.canvasPattern).toBe('noise')
    expect(api.effectivePrefs.value.canvasAurora).toBe(true)
  })

  it('mirrors the entitlement to localStorage for the pre-Vue boot splash', () => {
    setPremiumUi(true)
    expect(localStorage.getItem(PREMIUM_UI_CACHE_KEY)).toBe('1')
    setPremiumUi(false)
    expect(localStorage.getItem(PREMIUM_UI_CACHE_KEY)).toBe('0')
  })

  it('emits the canvas cell token only for a non-default scale (free for everyone)', async () => {
    await mountSuspended(Harness)
    expect(styleEl()!.textContent).not.toContain('--nexow-canvas-cell')

    api.prefs.value.canvasPatternScale = 'xl'
    await nextTick()
    expect(styleEl()!.textContent).toContain('--nexow-canvas-cell:48px')
  })
})
