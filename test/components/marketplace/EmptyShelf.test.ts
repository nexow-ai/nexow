// The empty marketplace shelf.
//
// A blank shelf has two completely different causes and the fix for one is useless
// for the other: filters that hide everything are lifted, an unpublished kind is
// published. So what is asserted here is that the component tells them apart — the
// filtered state offers the filters themselves (each removable on its own) and never
// a publish button, and the unpublished state offers the route to publishing this
// exact kind and never a "clear filters" that would clear nothing.
//
// The art is a button, not decoration: it is the only thing on an empty shelf a
// visitor can touch, so it has to carry a label and answer a click.

import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmptyShelf from '~/components/marketplace/EmptyShelf.vue'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { useThemesPanel } from '~/composables/ui-chrome/useThemesPanel'

describe('MarketplaceEmptyShelf', () => {
  beforeEach(() => {
    const { libraryOpen, libraryTab } = useWidgetLibrary()
    libraryOpen.value = false
    libraryTab.value = 'on-canvas'
    useThemesPanel().themesOpen.value = false
  })

  it('says nobody has published this kind yet, and offers the way to be first', async () => {
    const wrapper = await mountSuspended(EmptyShelf, { props: { kind: 'widget' } })

    expect(wrapper.text()).toContain('No widgets on this shelf yet')
    expect(wrapper.text()).toContain('Publish a widget')
    expect(wrapper.text()).not.toContain('Clear filters')
  })

  // A marketplace panel cannot publish anything itself — the thing being shared
  // lives somewhere else — so the button's whole job is to open the right somewhere.
  it('sends a widget publisher to the saved-widgets tab of the library', async () => {
    const wrapper = await mountSuspended(EmptyShelf, { props: { kind: 'widget' } })
    const { libraryOpen, libraryTab } = useWidgetLibrary()

    await wrapper.findAll('button').find((b) => b.text().includes('Publish a widget'))!.trigger('click')

    expect(libraryOpen.value).toBe(true)
    expect(libraryTab.value).toBe('library')
  })

  it('sends a theme publisher to Settings → Themes instead', async () => {
    const wrapper = await mountSuspended(EmptyShelf, { props: { kind: 'theme' } })

    await wrapper.findAll('button').find((b) => b.text().includes('Publish a theme'))!.trigger('click')

    expect(useThemesPanel().themesOpen.value).toBe(true)
    expect(useWidgetLibrary().libraryOpen.value).toBe(false)
  })

  // Filtered: the shelf has things, this VIEW doesn't. Publishing another one would
  // not make a single card appear, so that button must not be here.
  it('shows the filters that are hiding everything, each removable on its own', async () => {
    const wrapper = await mountSuspended(EmptyShelf, {
      props: {
        kind: 'widget',
        filtered: true,
        chips: [
          { id: 'query', label: '“binance”', icon: 'i-lucide-search' },
          { id: 'price', label: 'Paid', icon: 'i-lucide-coins' }
        ]
      }
    })

    expect(wrapper.text()).toContain('Nothing matches those filters')
    expect(wrapper.text()).not.toContain('Publish a widget')

    const chip = wrapper.find('button[aria-label="Remove the “binance” filter"]')
    expect(chip.exists()).toBe(true)
    await chip.trigger('click')
    expect(wrapper.emitted('lift')?.[0]).toEqual(['query'])

    await wrapper.findAll('button').find((b) => b.text().includes('Clear filters'))!.trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(1)
  })

  // "Is the whole marketplace empty, or just this corner of it?" is the question an
  // empty shelf raises, and the only useful answer is a way to the shelves that
  // aren't.
  it('points at the shelves that do have something, and says how much', async () => {
    const wrapper = await mountSuspended(EmptyShelf, {
      props: {
        kind: 'widget',
        // A bare shelf name answers "where else?" but not "is it worth going?".
        // The count is what makes the suggestion a recommendation rather than a
        // shrug — and `capped` says the probe stopped counting, not that there are
        // exactly nine.
        suggestions: [{ kind: 'theme', count: 4 }, { kind: 'bot', count: 9, capped: true }]
      }
    })

    expect(wrapper.text()).toContain('Shelves with something on them')
    expect(wrapper.text()).toContain('9+')

    const themes = wrapper.findAll('button').find((b) => b.text().includes('Themes'))
    expect(themes?.text()).toContain('4')
    await themes!.trigger('click')
    expect(wrapper.emitted('pick')?.[0]).toEqual(['theme'])
  })

  it('gives the art a label and sparks on a click', async () => {
    const wrapper = await mountSuspended(EmptyShelf, { props: { kind: 'agent' } })

    const art = wrapper.find('button[aria-label="Play the animation"]')
    expect(art.exists()).toBe(true)
    expect(wrapper.findAll('.burst-dot')).toHaveLength(0)

    await art.trigger('click')
    expect(wrapper.findAll('.burst-dot')).toHaveLength(10)
  })
})
