import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThemeGrid from '~/components/themes/ThemeGrid.vue'
import { defaultAppearance, type ThemeDef } from '~/composables/settings/useAppearance'

function theme(over: Partial<ThemeDef> = {}): ThemeDef {
  return { ...defaultAppearance().themes.light, ...over }
}

describe('ThemesThemeGrid', () => {
  it('renders selectable colour swatches for each item', async () => {
    const light = theme({ accent: { type: 'custom', hex: '#11aa55' } })
    const dark = theme({ accent: { type: 'custom', hex: '#22bb66' } })
    const wrapper = await mountSuspended(ThemeGrid, {
      props: {
        items: [
          { id: 'a', label: 'Alpha', light, dark, selected: true },
          { id: 'b', label: 'Beta', light, dark }
        ]
      }
    })

    const alpha = wrapper.find('button[aria-label="Alpha"]')
    const beta = wrapper.find('button[aria-label="Beta"]')
    expect(alpha.exists()).toBe(true)
    expect(beta.exists()).toBe(true)
    expect(alpha.attributes('aria-pressed')).toBe('true')
    expect(beta.attributes('aria-pressed')).toBe('false')
  })

  it('emits select when a swatch is clicked', async () => {
    const look = theme()
    const wrapper = await mountSuspended(ThemeGrid, {
      props: {
        items: [{ id: 'solarized', label: 'Solarized', light: look, dark: look }]
      }
    })

    await wrapper.find('button[aria-label="Solarized"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['solarized'])
  })

  it('shows labels in the labeled tile variant', async () => {
    const look = theme()
    const wrapper = await mountSuspended(ThemeGrid, {
      props: {
        labeled: true,
        items: [{ id: 'nexow', label: 'Nexow', light: look, dark: look }]
      }
    })

    expect(wrapper.text()).toContain('Nexow')
  })
})
