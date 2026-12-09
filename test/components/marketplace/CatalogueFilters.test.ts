// The Marketplace filter deck.
//
// Every filter is on screen and every chip is a TOGGLE — pressing the active one
// again lifts it — so there is no "All" chip and no dropdown. What is protected here
// is that contract: chips write their v-model and lift on a second press, sort is a
// two-position switch, clear-all exists only while a filter is on (and says how
// many), and the "Works with" rail appears only when the shelf has connectors.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CatalogueFilters from '~/components/marketplace/CatalogueFilters.vue'

type Values = {
  query: string
  sort: 'installs' | 'recent'
  price: 'free' | 'paid' | null
  category: string | null
  connector: string | null
}

async function mount(initial: Partial<Values> = {}, connectors: { value: string; label: string; count: number }[] = []) {
  const values: Values = { query: '', sort: 'installs', price: null, category: null, connector: null, ...initial }
  const wrapper = await mountSuspended(CatalogueFilters, {
    props: {
      ...values,
      connectors,
      'onUpdate:query': (v: string) => { values.query = v; void wrapper.setProps({ query: v }) },
      'onUpdate:sort': (v: Values['sort']) => { values.sort = v; void wrapper.setProps({ sort: v }) },
      'onUpdate:price': (v: Values['price']) => { values.price = v; void wrapper.setProps({ price: v }) },
      'onUpdate:category': (v: string | null) => { values.category = v; void wrapper.setProps({ category: v }) },
      'onUpdate:connector': (v: string | null) => { values.connector = v; void wrapper.setProps({ connector: v }) }
    }
  })
  return { wrapper, values }
}

const button = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper'], text: string) =>
  wrapper.findAll('button').find((b) => b.text().trim().startsWith(text))!

describe('MarketplaceCatalogueFilters', () => {
  it('toggles a category on, and off again on a second press', async () => {
    const { wrapper, values } = await mount()
    const trading = button(wrapper, 'Trading')
    expect(trading.attributes('aria-pressed')).toBe('false')

    await trading.trigger('click')
    expect(values.category).toBe('trading')
    expect(button(wrapper, 'Trading').attributes('aria-pressed')).toBe('true')

    await button(wrapper, 'Trading').trigger('click')
    expect(values.category).toBeNull()
  })

  it('treats Free and Paid as one choice that can also be none', async () => {
    const { wrapper, values } = await mount()
    await button(wrapper, 'Free').trigger('click')
    expect(values.price).toBe('free')
    await button(wrapper, 'Paid').trigger('click')
    expect(values.price).toBe('paid')
    await button(wrapper, 'Paid').trigger('click')
    expect(values.price).toBeNull()
  })

  it('switches sort between Popular and New', async () => {
    const { wrapper, values } = await mount()
    const radios = wrapper.findAll('[role="radio"]')
    expect(radios).toHaveLength(2)
    expect(radios[0]!.attributes('aria-checked')).toBe('true')

    await radios[1]!.trigger('click')
    expect(values.sort).toBe('recent')
    expect(wrapper.find('.sort-switch').attributes('data-side')).toBe('end')
  })

  it('offers clear-all only while something is filtering, with how many', async () => {
    const { wrapper: bare } = await mount({ sort: 'recent' })
    // Sort is an ordering, not a filter.
    expect(bare.find('button[aria-label="Clear filters"]').exists()).toBe(false)

    const { wrapper } = await mount({ query: 'btc', category: 'news', price: 'free' })
    const clear = wrapper.find('button[aria-label="Clear filters"]')
    expect(clear.exists()).toBe(true)
    expect(clear.text()).toContain('3')
    await clear.trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(1)
  })

  it('shows the Works-with rail only when the shelf has connectors', async () => {
    const { wrapper: none } = await mount()
    expect(none.text()).not.toContain('Works with')

    const { wrapper, values } = await mount({}, [
      { value: 'binance', label: 'Binance', count: 12 },
      { value: 'alpaca', label: 'Alpaca', count: 3 }
    ])
    expect(wrapper.text()).toContain('Works with')
    // Folded until asked for: the rail of logos opens from its row-1 button.
    expect(wrapper.findAll('.connector-chip')).toHaveLength(0)
    await wrapper.find('[data-testid="works-with-toggle"]').trigger('click')
    const chips = wrapper.findAll('.connector-chip')
    expect(chips).toHaveLength(2)
    expect(chips[0]!.text()).toContain('Binance')
    expect(chips[0]!.text()).toContain('12')

    await wrapper.findAll('.connector-chip')[1]!.trigger('click')
    expect(values.connector).toBe('alpaca')
    // The chosen connector names itself on the button, rail open or not.
    expect(wrapper.find('[data-testid="works-with-toggle"]').text()).toContain('Alpaca')
    await wrapper.findAll('.connector-chip')[1]!.trigger('click')
    expect(values.connector).toBeNull()
  })

  it('clears the search from inside the box', async () => {
    const { wrapper, values } = await mount({ query: 'eth' })
    await wrapper.find('button[aria-label="Clear search"]').trigger('click')
    expect(values.query).toBe('')
  })

  // The Templates tab wears the same deck with its own shelves: search and category
  // chips only, since a template has no popularity to sort by and no price to filter.
  it('plain: shows the given categories and neither the sort switch nor the price chips', async () => {
    let category: string | null = null
    const wrapper = await mountSuspended(CatalogueFilters, {
      props: {
        query: '',
        category,
        plain: true,
        searchPlaceholder: 'Search templates…',
        categoryItems: [
          { slug: 'games', label: 'Games', icon: 'i-lucide-gamepad-2', hue: 130 },
          { slug: 'sport', label: 'Sport', icon: 'i-lucide-trophy', hue: 50 }
        ],
        'onUpdate:category': (v: string | null) => { category = v; void wrapper.setProps({ category: v }) }
      }
    })

    expect(wrapper.find('.sort-switch').exists()).toBe(false)
    expect(wrapper.findAll('button.filter-chip').map((b) => b.text().trim())).toEqual(['Games', 'Sport'])
    expect(wrapper.find('input').attributes('placeholder')).toBe('Search templates…')

    await button(wrapper, 'Sport').trigger('click')
    expect(category).toBe('sport')
    expect(button(wrapper, 'Sport').attributes('aria-pressed')).toBe('true')
  })
})
