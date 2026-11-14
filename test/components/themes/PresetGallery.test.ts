import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import PresetGallery from '~/components/themes/PresetGallery.vue'
import { defaultAppearance } from '~/composables/settings/useAppearance'
import type { ThemeGridItem } from '~/themes/themeCard'
import type { PresetCollection } from '~/themes/presets/collections'

const SHELVES: PresetCollection[] = ['minimal', 'moody', 'soft', 'vivid', 'premium']

/** Twelve fake templates spread over the shelves (vivid gets three). */
function items(opts: { lockPremium?: boolean, selected?: string } = {}): ThemeGridItem[] {
  return Array.from({ length: 12 }, (_, i) => {
    const collection = i >= 9 ? 'vivid' : SHELVES[i % SHELVES.length]!
    const id = `t${i}`
    return {
      id,
      label: `Theme ${i}`,
      prefs: defaultAppearance(),
      collection,
      selected: opts.selected === id,
      tier: collection === 'premium' && opts.lockPremium
        ? { accent: '#b072ff', label: 'Unlock', mark: 'supporter' as const, onClick: () => {}, locks: true }
        : null
    }
  })
}

function cards(wrapper: VueWrapper): string[] {
  return wrapper.findAll('.tc__name').map(n => n.text())
}
function chip(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('button.shelf-chip').find(b => b.text().startsWith(label))!
}

describe('ThemesPresetGallery', () => {
  it('folds "All" to the first cards and unfolds on Show all', async () => {
    const wrapper = await mountSuspended(PresetGallery, { props: { items: items() } }) as unknown as VueWrapper
    expect(cards(wrapper)).toHaveLength(8)
    const toggle = wrapper.findAll('button').find(b => b.text() === 'Show all 12')
    expect(toggle).toBeTruthy()
    await toggle!.trigger('click')
    expect(cards(wrapper)).toHaveLength(12)
    expect(wrapper.findAll('button').some(b => b.text() === 'Show less')).toBe(true)
  })

  it('filters by shelf and shows a whole shelf unfolded', async () => {
    const wrapper = await mountSuspended(PresetGallery, { props: { items: items() } }) as unknown as VueWrapper
    await chip(wrapper, 'Vivid').trigger('click')
    expect(chip(wrapper, 'Vivid').attributes('aria-pressed')).toBe('true')
    // t3 + t8 by rotation, t9–t11 explicitly.
    expect(cards(wrapper)).toEqual(['Theme 3', 'Theme 8', 'Theme 9', 'Theme 10', 'Theme 11'])
    expect(wrapper.findAll('button').some(b => b.text().startsWith('Show all'))).toBe(false)
  })

  it('pitches the premium shelf only to an account that can\'t render it', async () => {
    const locked = await mountSuspended(PresetGallery, { props: { items: items({ lockPremium: true }) } }) as unknown as VueWrapper
    await chip(locked, 'Premium').trigger('click')
    expect(locked.text()).toContain('a plan unlocks them')

    const open = await mountSuspended(PresetGallery, { props: { items: items() } }) as unknown as VueWrapper
    await chip(open, 'Premium').trigger('click')
    expect(open.text()).not.toContain('a plan unlocks them')
  })

  it('unfolds by itself when the applied template sits below the fold', async () => {
    const wrapper = await mountSuspended(PresetGallery, { props: { items: items({ selected: 't10' }) } }) as unknown as VueWrapper
    expect(cards(wrapper)).toContain('Theme 10')
  })

  it('re-emits a card selection', async () => {
    const wrapper = await mountSuspended(PresetGallery, { props: { items: items() } }) as unknown as VueWrapper
    await wrapper.find('button[aria-label="Theme 1"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['t1'])
  })
})
