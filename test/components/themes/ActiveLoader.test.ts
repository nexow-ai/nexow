// @vitest-environment nuxt
//
// The in-app loading indicator has one job beyond spinning: it must be the SAME
// loader the user picked for the boot splash, in the colors that splash resolves to,
// so a widget rendering looks like the app booting rather than like a stock spinner.
// It reads the GATED prefs, so a lapsed subscriber gets the free ring back.

import { describe, it, expect, beforeEach } from 'vitest'
import { reactive, nextTick, defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'

const colorModeState = reactive({ value: 'light', preference: 'system' })
mockNuxtImport('useColorMode', () => () => colorModeState)

import ActiveLoader from '~/components/themes/ActiveLoader.vue'
import { useAppearance, __resetAppearanceApplyLayer } from '~/composables/settings/useAppearance'
import { setPremiumTier } from '~/billing/entitlements'

let api: ReturnType<typeof useAppearance>
const Harness = defineComponent({
  setup() {
    api = useAppearance()
    return () => null
  }
})

const mount = (props: Record<string, unknown> = {}) => mountSuspended(ActiveLoader, { props })
const mark = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'ThemesLoaderMark' })

describe('ThemesActiveLoader', () => {
  beforeEach(async () => {
    __resetAppearanceApplyLayer()
    localStorage.clear()
    // Most cases are about the loader, not the paywall — start entitled so the pick
    // survives the gate; the gating case sets its own tier.
    setPremiumTier('sponsor')
    colorModeState.value = 'light'
    await mountSuspended(Harness)
  })

  it('draws the loader style the theme selected', async () => {
    api.prefs.value.splashLoader = 'comet'
    await nextTick()

    expect(mark(await mount()).props('loader')).toBe('comet')
  })

  // A pick that has fallen out of reach is downgraded where prefs become pixels, so
  // the loader must ask for the gated value rather than the saved one.
  it('falls back to the free ring for an account that lost the pick', async () => {
    api.prefs.value.splashLoader = 'comet'
    setPremiumTier('free')
    await nextTick()

    expect(mark(await mount()).props('loader')).toBe('rounded')
  })

  it('inks it with the splash fill, theme accent included', async () => {
    api.prefs.value.themes.light.accent = { type: 'palette', name: 'violet' }
    await nextTick()

    expect(mark(await mount()).props('fill')).toBe('#8b5cf6')
  })

  it('follows the mode: dark gets the dark override', async () => {
    api.prefs.value.splashLoaderColors.dark.fill = '#00ff00'
    colorModeState.value = 'dark'
    await nextTick()

    expect(mark(await mount()).props('fill')).toBe('#00ff00')
  })

  it('announces itself to screen readers, in the caller\'s words when given', async () => {
    const plain = await mount()
    expect(plain.find('[role="status"]').attributes('aria-label')).toBe('Loading…')

    const named = await mount({ label: 'Rendering widget…' })
    expect(named.find('[role="status"]').attributes('aria-label')).toBe('Rendering widget…')
  })

  it('scales the whole mark from one size', async () => {
    const wrapper = await mount({ size: 40 })

    expect(mark(wrapper).props('size')).toBe(40)
    expect(mark(wrapper).attributes('style')).toContain('--loader-size: 40px')
  })
})
