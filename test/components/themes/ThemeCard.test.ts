import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThemeCard from '~/components/themes/ThemeCard.vue'
import { defaultAppearance, type AppearancePrefs } from '~/composables/settings/useAppearance'
import type { ThemeGridItem } from '~/themes/themeCard'

function look(over: Partial<AppearancePrefs> = {}): AppearancePrefs {
  const p = { ...defaultAppearance(), ...over }
  p.themes.light.accent = { type: 'custom', hex: '#11aa55' }
  p.themes.dark.accent = { type: 'custom', hex: '#22bb66' }
  return p
}

function mount(item: Partial<ThemeGridItem> = {}, mode: 'light' | 'dark' = 'dark') {
  return mountSuspended(ThemeCard, {
    props: { item: { id: 'x', label: 'Xenon', prefs: look(), ...item }, mode }
  })
}

describe('ThemesThemeCard', () => {
  it('paints the card in its own theme: scoped accent for the shown mode', async () => {
    const dark = await mount({}, 'dark')
    const hit = dark.find('button[aria-label="Xenon"]').element as HTMLElement
    expect(hit.style.getPropertyValue('--ui-primary')).toBe('#22bb66')

    const light = await mount({}, 'light')
    const hitL = light.find('button[aria-label="Xenon"]').element as HTMLElement
    expect(hitL.style.getPropertyValue('--ui-primary')).toBe('#11aa55')
  })

  it('wears the real canvas pattern class and the theme font on its name', async () => {
    const wrapper = await mount({ prefs: look({ canvasPattern: 'grid', fonts: { sans: 'sora', mono: 'default' } }) })
    expect(wrapper.find('.canvas-grid.canvas-pattern--grid').exists()).toBe(true)
    const name = wrapper.find('.tc__name')
    expect(name.text()).toBe('Xenon')
    expect((name.element as HTMLElement).style.fontFamily).toContain('--font-sora')
  })

  it('selects on click and reports aria-pressed', async () => {
    const wrapper = await mount({ selected: true })
    const hit = wrapper.find('button[aria-label="Xenon"]')
    expect(hit.attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('.tc__check').exists()).toBe(true)
    await hit.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['x'])
  })

  it('a locked card shows its tier chip and opens the upgrade instead of selecting', async () => {
    const onClick = vi.fn()
    const wrapper = await mount({
      tier: { accent: '#22c55e', label: 'Unlock with Sponsor', mark: 'sponsor', onClick, locks: true }
    })
    expect(wrapper.find('button[aria-label="Unlock with Sponsor"]').exists()).toBe(true)
    await wrapper.find('button[aria-label="Xenon"]').trigger('click')
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('offers its kebab menu as a sibling of the card button, never nested in it', async () => {
    const wrapper = await mount({ menu: [[{ label: 'Rename' }]] })
    const kebab = wrapper.find('button[aria-label="Actions for Xenon"]')
    expect(kebab.exists()).toBe(true)
    expect(kebab.element.closest('button[aria-label="Xenon"]')).toBeNull()
  })
})
