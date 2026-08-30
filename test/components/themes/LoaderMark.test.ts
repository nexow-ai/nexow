// One drawing, three shapes: the eight splash loader styles collapse onto a ring, a
// pulse, a stack of bars or a single bar. The picker tile and every in-app loading
// state share this component, so what matters is that each style still picks its own
// shape and that the whole mark scales from the one size prop.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LoaderMark from '~/components/themes/LoaderMark.vue'
import { SPLASH_LOADERS, type SplashLoaderKey } from '~/composables/settings/useAppearance'

const mount = (loader: SplashLoaderKey, props: Record<string, unknown> = {}) =>
  mountSuspended(LoaderMark, { props: { loader, fill: '#ff0000', ...props } })

describe('ThemesLoaderMark', () => {
  it.each([
    ['rounded', '.lm-ring__arc'],
    ['pulse', '.lm-pulse__core'],
    ['ripple', '.lm-pulse__wave--3'],
    ['orbit', '.lm-orbit__dot'],
    ['comet', '.lm-orbit__tail'],
    ['bars', '.lm-bars'],
    ['horizontal', '.lm-bar'],
    ['shimmer', '.lm-bar__fill--shimmer']
  ] as const)('draws %s as %s', async (loader, selector) => {
    const wrapper = await mount(loader)

    expect(wrapper.find(selector).exists()).toBe(true)
  })

  // Ripple is Pulse without the core: three waves, nothing in the middle.
  it('leaves the core out of ripple', async () => {
    const wrapper = await mount('ripple')

    expect(wrapper.find('.lm-pulse__core').exists()).toBe(false)
    expect(wrapper.findAll('.lm-pulse__wave')).toHaveLength(3)
  })

  it('only trails the comet, not the plain orbit', async () => {
    expect((await mount('orbit')).find('.lm-orbit__tail').exists()).toBe(false)
    expect((await mount('comet')).find('.lm-orbit__tail').exists()).toBe(true)
  })

  it('carries the ink color and the size as the vars the CSS derives from', async () => {
    const wrapper = await mount('rounded', { fill: '#00ff88', size: 32 })
    const style = wrapper.attributes('style')

    expect(style).toContain('--loader-fill: #00ff88')
    expect(style).toContain('--loader-size: 32px')
  })

  it('renders something for every style the picker offers', async () => {
    for (const loader of Object.keys(SPLASH_LOADERS) as SplashLoaderKey[]) {
      const wrapper = await mount(loader)
      expect(wrapper.find('.lm').element.children.length).toBeGreaterThan(0)
    }
  })
})
