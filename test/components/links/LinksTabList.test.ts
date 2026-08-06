// The list half of the Links tab. Two things here are easy to get wrong and both
// mislead the user about what a link actually does:
//
//   * DIRECTION IS RELATIVE. The same stored link renders "→" on the source
//     widget and "←" on the target. A glyph derived from the row instead of from
//     `widgetId` would tell one of the two widgets the data flows the wrong way.
//   * THE LIST IS SCOPED. A screen's links all live in one store; showing a link
//     between two OTHER widgets on this widget's tab would invite deleting it.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksTabList from '~/components/links/LinksTabList.vue'
import type { Link } from '~/widgets/db/linkDb'
import type { Widget } from '~/composables/widgets/useDashboards'

const linksArr = ref<Link[]>([])
const create = vi.fn(async (input: Partial<Link>) => ({ id: 'L-new', ...input }) as Link)
const remove = vi.fn(async () => {})
const toggle = vi.fn()

vi.mock('~/composables/links/useLinks', () => ({
  useLinks: () => ({ links: linksArr, create, remove, toggle })
}))

function link(over: Partial<Link> = {}): Link {
  return {
    id: 'L1',
    title: 'My link',
    sourceWidgetId: 'w1',
    targetWidgetId: 'w2',
    bidirectional: false,
    enabled: true,
    versions: [],
    activeVersionId: null,
    ...over
  } as Link
}

const widget = (id: string, title: string): Widget =>
  ({ id, title, fx: 0, fy: 0, fw: 1, fh: 1 }) as Widget

const SIBLINGS = [widget('w1', 'Chart'), widget('w2', 'Ticker'), widget('w3', 'News')]

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(LinksTabList, {
    props: { widgetId: 'w1', siblings: SIBLINGS, ...props }
  })
}

beforeEach(() => {
  linksArr.value = []
  vi.clearAllMocks()
})

describe('LinksTabList', () => {
  describe('the new-link form', () => {
    it('offers every sibling except this widget', async () => {
      const wrapper = await mount()
      const select = wrapper.findComponent({ name: 'USelect' })

      expect(select.props('items')).toEqual([
        { label: 'Ticker', value: 'w2' },
        { label: 'News', value: 'w3' }
      ])
    })

    // A link needs two endpoints; offering the form with nothing to link to just
    // produces an empty dropdown.
    it('explains itself instead of offering an empty picker when alone on the screen', async () => {
      const wrapper = await mount({ siblings: [widget('w1', 'Chart')] })

      expect(wrapper.text()).toContain('Add another widget to this screen to link with.')
      expect(wrapper.findComponent({ name: 'USelect' }).exists()).toBe(false)
    })

    it('creates from this widget and opens the new link for editing', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'USelect' }).vm.$emit('update:modelValue', 'w3')
      wrapper.findAllComponents({ name: 'USwitch' })[0]!.vm.$emit('update:modelValue', true)
      await wrapper.vm.$nextTick()

      await wrapper.findAll('button').find(b => b.text().includes('Create'))!.trigger('click')

      expect(create).toHaveBeenCalledWith({
        sourceWidgetId: 'w1',
        targetWidgetId: 'w3',
        bidirectional: true
      })
      expect(wrapper.emitted('edit')).toEqual([['L-new']])
    })

    // Leaving the previous target selected makes the next Create silently link the
    // wrong pair.
    it('clears the form after creating', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'USelect' }).vm.$emit('update:modelValue', 'w3')
      await wrapper.vm.$nextTick()
      await wrapper.findAll('button').find(b => b.text().includes('Create'))!.trigger('click')
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'USelect' }).props('modelValue')).toBe('')
      expect(wrapper.findAllComponents({ name: 'USwitch' })[0]!.props('modelValue')).toBe(false)
    })

    it('cannot create without a target', async () => {
      const wrapper = await mount()
      const button = wrapper.findAllComponents({ name: 'UButton' })
        .find(b => b.props('label') === 'Create')!

      expect(button.props('disabled')).toBe(true)
    })
  })

  describe('the link list', () => {
    it('explains what Links are when this widget has none', async () => {
      linksArr.value = [link({ id: 'other', sourceWidgetId: 'w2', targetWidgetId: 'w3' })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('What are Links?')
      expect(wrapper.text()).toContain('wires events between two widgets')
      expect(wrapper.findComponent({ name: 'LinksEmptyArt' }).exists()).toBe(true)
    })

    // The store holds every link on the screen; only the ones touching this widget
    // belong on its tab.
    it('lists only the links touching this widget, from either end', async () => {
      linksArr.value = [
        link({ id: 'a', title: 'Outgoing', sourceWidgetId: 'w1', targetWidgetId: 'w2' }),
        link({ id: 'b', title: 'Incoming', sourceWidgetId: 'w3', targetWidgetId: 'w1' }),
        link({ id: 'c', title: 'Elsewhere', sourceWidgetId: 'w2', targetWidgetId: 'w3' })
      ]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Outgoing')
      expect(wrapper.text()).toContain('Incoming')
      expect(wrapper.text()).not.toContain('Elsewhere')
    })

    it.each([
      ['→ Ticker', { sourceWidgetId: 'w1', targetWidgetId: 'w2' }],
      ['← News', { sourceWidgetId: 'w3', targetWidgetId: 'w1' }],
      ['↔ Ticker', { sourceWidgetId: 'w1', targetWidgetId: 'w2', bidirectional: true }]
    ])('shows %s from this widget\'s point of view', async (glyph, shape) => {
      linksArr.value = [link(shape)]
      const wrapper = await mount()

      expect(wrapper.text()).toContain(glyph)
    })

    // A widget deleted off the screen leaves its links behind; the row still has
    // to render rather than blowing up on a missing title.
    it('names a vanished endpoint rather than rendering a blank', async () => {
      linksArr.value = [link({ targetWidgetId: 'gone' })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Unknown widget')
    })

    it('opens a link for editing when its row is clicked', async () => {
      linksArr.value = [link({ id: 'L7', title: 'Sync symbol' })]
      const wrapper = await mount()

      await wrapper.findAll('button').find(b => b.text().includes('Sync symbol'))!.trigger('click')

      expect(wrapper.emitted('edit')).toEqual([['L7']])
    })

    it('toggles a link without opening it', async () => {
      linksArr.value = [link({ id: 'L7' })]
      const wrapper = await mount()

      wrapper.findAllComponents({ name: 'USwitch' }).at(-1)!.vm.$emit('update:modelValue', false)

      expect(toggle).toHaveBeenCalledWith('L7', false)
      expect(wrapper.emitted('edit')).toBeUndefined()
    })

    it('deletes a link', async () => {
      linksArr.value = [link({ id: 'L7' })]
      const wrapper = await mount()

      await wrapper.find('button[aria-label="Delete link"]').trigger('click')

      expect(remove).toHaveBeenCalledWith('L7')
    })

    // A disabled link is still listed — it is dimmed, not hidden, so it can be
    // switched back on.
    it('dims a disabled link but keeps it in the list', async () => {
      linksArr.value = [link({ enabled: false })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('My link')
      expect(wrapper.html()).toContain('opacity-60')
    })

    it('labels the switch by what it will do', async () => {
      linksArr.value = [link({ enabled: false })]
      const wrapper = await mount()

      expect(wrapper.find('[aria-label="Enable link"]').exists()).toBe(true)
      expect(wrapper.find('[aria-label="Disable link"]').exists()).toBe(false)
    })
  })
})
