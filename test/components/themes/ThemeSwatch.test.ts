// The split pill next to each theme name: light look on the left, dark on the
// right. Purely decorative, but it is the ONLY at-a-glance identifier in the list,
// so it has to preview what the page will actually look like — which means
// resolving the background the same way the app does (explicit surface override
// wins, then a custom neutral tint, then the per-mode default) and rendering a
// gradient accent as a gradient rather than as its first stop.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThemeSwatch from '~/components/themes/ThemeSwatch.vue'
import { defaultAppearance, type ThemeDef } from '~/composables/settings/useAppearance'

function theme(over: Partial<ThemeDef> = {}): ThemeDef {
  return { ...defaultAppearance().themes.light, ...over }
}

const mount = (light: ThemeDef, dark: ThemeDef) =>
  mountSuspended(ThemeSwatch, { props: { light, dark } })

/** The two half-pills, light then dark. */
const halves = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('span.grid')
const dots = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('span.size-1\\.5')

describe('ThemeSwatch', () => {
  describe('the page background', () => {
    it('falls back to white and near-black when a theme sets nothing', async () => {
      const wrapper = await mount(theme(), theme())

      expect(halves(wrapper)[0]!.attributes('style')).toContain('rgb(255, 255, 255)')
      expect(halves(wrapper)[1]!.attributes('style')).toContain('rgb(10, 10, 10)')
    })

    it('previews an explicit surface override', async () => {
      const surfaces = { bg: '#112233', elevated: null, border: null }
      const wrapper = await mount(theme({ surfaces }), theme())

      expect(halves(wrapper)[0]!.attributes('style')).toContain('rgb(17, 34, 51)')
    })

    // A tinted-neutral theme has no explicit bg, but its page is not white.
    it('previews a custom neutral tint when there is no surface override', async () => {
      const wrapper = await mount(theme({ neutralCustom: '#445566' }), theme())

      expect(halves(wrapper)[0]!.attributes('style')).toContain('rgb(68, 85, 102)')
    })

    // Both can be set; the explicit surface is the one that actually paints.
    it('prefers the surface override over the neutral tint', async () => {
      const wrapper = await mount(
        theme({ surfaces: { bg: '#112233', elevated: null, border: null }, neutralCustom: '#445566' }),
        theme()
      )

      expect(halves(wrapper)[0]!.attributes('style')).toContain('rgb(17, 34, 51)')
    })
  })

  describe('the accent dot', () => {
    it('paints a flat custom accent', async () => {
      const wrapper = await mount(theme({ accent: { type: 'custom', hex: '#ff0088' } }), theme())

      expect(dots(wrapper)[0]!.attributes('style')).toContain('rgb(255, 0, 136)')
    })

    // Flattening a gradient accent to its first stop would make two different
    // themes' pills identical.
    it('paints a gradient accent as a gradient', async () => {
      const accent = {
        type: 'customGradient' as const,
        from: '#ff0000',
        to: '#0000ff',
        mid: null,
        angle: 90
      }
      const wrapper = await mount(theme({ accent }), theme())

      expect(dots(wrapper)[0]!.attributes('style')).toContain('gradient')
    })

    it('gives each side its own accent', async () => {
      const wrapper = await mount(
        theme({ accent: { type: 'custom', hex: '#ff0000' } }),
        theme({ accent: { type: 'custom', hex: '#0000ff' } })
      )

      expect(dots(wrapper)[0]!.attributes('style')).toContain('rgb(255, 0, 0)')
      expect(dots(wrapper)[1]!.attributes('style')).toContain('rgb(0, 0, 255)')
    })
  })

  // It duplicates the theme name it sits beside; announcing it would just repeat.
  it('is hidden from assistive tech', async () => {
    const wrapper = await mount(theme(), theme())

    expect(wrapper.attributes('aria-hidden')).toBe('true')
  })
})
