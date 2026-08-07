// @vitest-environment nuxt
//
// The installed-PWA chrome color. Two things are easy to get silently wrong here
// and both are asserted below: there must stay EXACTLY ONE theme-color tag (a
// second one wins over the live value by document order — see the note in
// useBrowserThemeColor), and the value has to be a plain sRGB hex, because a
// themed surface resolves to `oklch(…)` which the OS chrome may not parse.

import { describe, it, expect, beforeAll } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useBrowserThemeColor, syncBrowserThemeColor, FALLBACK_THEME_COLOR } from '~/composables/settings/useBrowserThemeColor'

const metas = () => Array.from(document.head.querySelectorAll('meta[name="theme-color"]'))
const content = () => metas()[0]?.getAttribute('content')

const Harness = defineComponent({
  setup() {
    useBrowserThemeColor()
    return () => null
  }
})

/** unhead patches the DOM off a debounced (rAF/timer) render, so head assertions
 *  need more than a nextTick. */
async function flushHead(until: () => boolean) {
  for (let i = 0; i < 40; i++) {
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 5))
    if (until()) return
  }
}

describe('useBrowserThemeColor', () => {
  beforeAll(async () => {
    document.documentElement.style.setProperty('--ui-bg', 'rgb(1, 2, 3)')
    await mountSuspended(Harness)
    await flushHead(() => !!content())
  })

  it('keeps a single theme-color tag', () => {
    expect(metas()).toHaveLength(1)
  })

  it('paints it with the surface color the active theme resolves to', () => {
    // happy-dom has no canvas, so the resolved color passes through unconverted;
    // the sRGB-hex conversion itself is covered by the real-browser check.
    expect(content()).toBe('rgb(1, 2, 3)')
    // The brand green this replaced must be gone.
    expect(content()).not.toBe('#22c55e')
  })

  it('follows a theme change', async () => {
    document.documentElement.style.setProperty('--ui-bg', 'rgb(9, 9, 11)')
    syncBrowserThemeColor('dark')
    await flushHead(() => content() === 'rgb(9, 9, 11)')
    expect(content()).toBe('rgb(9, 9, 11)')
    expect(metas()).toHaveLength(1)
  })

  it('falls back to the mode default when the surface is unreadable', async () => {
    document.documentElement.style.removeProperty('--ui-bg')

    syncBrowserThemeColor('light')
    await flushHead(() => content() === FALLBACK_THEME_COLOR.light)
    expect(content()).toBe(FALLBACK_THEME_COLOR.light)

    syncBrowserThemeColor('dark')
    await flushHead(() => content() === FALLBACK_THEME_COLOR.dark)
    expect(content()).toBe(FALLBACK_THEME_COLOR.dark)
  })
})
