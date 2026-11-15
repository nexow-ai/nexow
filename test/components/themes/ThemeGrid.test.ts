import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThemeGrid from '~/components/themes/ThemeGrid.vue'
import { defaultAppearance, type AppearancePrefs } from '~/composables/settings/useAppearance'

function look(hex = '#11aa55'): AppearancePrefs {
  const p = defaultAppearance()
  p.themes.light.accent = { type: 'custom', hex }
  p.themes.dark.accent = { type: 'custom', hex }
  return p
}

describe('ThemesThemeGrid', () => {
  it('renders one selectable card per item', async () => {
    const wrapper = await mountSuspended(ThemeGrid, {
      props: {
        items: [
          { id: 'a', label: 'Alpha', prefs: look(), selected: true },
          { id: 'b', label: 'Beta', prefs: look('#22bb66') }
        ]
      }
    })

    const alpha = wrapper.find('button[aria-label="Alpha"]')
    const beta = wrapper.find('button[aria-label="Beta"]')
    expect(alpha.exists()).toBe(true)
    expect(beta.exists()).toBe(true)
    expect(alpha.attributes('aria-pressed')).toBe('true')
    expect(beta.attributes('aria-pressed')).toBe('false')
    // Cards are always labelled — the name is on the tile, not only in a tooltip.
    expect(wrapper.text()).toContain('Alpha')
    expect(wrapper.text()).toContain('Beta')
  })

  it('emits select when a card is clicked', async () => {
    const wrapper = await mountSuspended(ThemeGrid, {
      props: { items: [{ id: 'solarized', label: 'Solarized', prefs: look() }] }
    })

    await wrapper.find('button[aria-label="Solarized"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['solarized'])
  })

  it('a locked card runs its upgrade instead of selecting', async () => {
    const onClick = vi.fn()
    const wrapper = await mountSuspended(ThemeGrid, {
      props: {
        items: [{
          id: 'aurora',
          label: 'Aurora',
          prefs: look(),
          tier: { accent: '#b072ff', label: 'Unlock with Supporter', mark: 'supporter', onClick, locks: true }
        }]
      }
    })

    await wrapper.find('button[aria-label="Aurora"]').trigger('click')
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('renders an extra tile from the #after slot', async () => {
    const wrapper = await mountSuspended(ThemeGrid, {
      props: { items: [] },
      slots: { after: '<button aria-label="New theme">+</button>' }
    })
    expect(wrapper.find('button[aria-label="New theme"]').exists()).toBe(true)
  })
})
