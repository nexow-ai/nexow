import { describe, it, expect } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryRow from '~/components/library/LibraryRow.vue'

// LibraryRow wraps EditableLabel + a grip handle + an #actions slot. It emits
// 'rename' (the committed title, via double-click) and 'dragstart'.
describe('LibraryRow', () => {
  it('renders the title and the optional subtitle', async () => {
    const wrapper = await mountSuspended(LibraryRow, {
      props: { title: 'Sales widget', subtitle: 'Screen 1' }
    })
    expect(wrapper.text()).toContain('Sales widget')
    expect(wrapper.text()).toContain('Screen 1')
  })

  it('omits the subtitle element when no subtitle is given', async () => {
    const wrapper = await mountSuspended(LibraryRow, {
      props: { title: 'Bare' }
    })
    expect(wrapper.text()).toContain('Bare')
    // The subtitle span is only rendered when a subtitle prop is present. Match
    // its specific class (`text-[11px]`) — a bare `span.text-dimmed` would also
    // hit the grip UIcon, which renders a `text-dimmed` <span>.
    expect(wrapper.findAll('span.text-\\[11px\\]').length).toBe(0)
  })

  it('double-clicking the title opens an input; Enter emits the committed rename', async () => {
    const wrapper = await mountSuspended(LibraryRow, {
      props: { title: 'Old name' }
    })
    // The EditableLabel renders its resting value in a span with the passed
    // label-class. A bare `span` would hit the grip UIcon's <span> first, so
    // target the title span specifically (its `text-highlighted` label class)
    // and dblclick it to switch into the inline input.
    await wrapper.find('span.text-highlighted').trigger('dblclick')
    await wrapper.vm.$nextTick()

    const input = wrapper.find('input')
    expect(input.exists()).toBe(true)

    await input.setValue('New name')
    await input.trigger('keydown.enter')

    expect(wrapper.emitted('rename')).toEqual([['New name']])
  })

  it('renders slotted #actions', async () => {
    const wrapper = await mountSuspended(LibraryRow, {
      props: { title: 'With actions' },
      slots: {
        actions: () => h('button', { 'data-test': 'locate' }, 'locate')
      }
    })
    expect(wrapper.find('[data-test="locate"]').exists()).toBe(true)
  })

  it('emits dragstart when the row is dragged', async () => {
    const wrapper = await mountSuspended(LibraryRow, {
      props: { title: 'Draggable' }
    })
    await wrapper.find('div[draggable]').trigger('dragstart')
    expect(wrapper.emitted('dragstart')).toBeTruthy()
  })

  // layout="tile" is the same item as a card cell — what every tab renders once the
  // panel is wide enough (see useLibraryLayout). Same props, slots and events.
  describe('tile layout', () => {
    it('keeps the title, subtitle, #actions and rename in the card shape', async () => {
      const wrapper = await mountSuspended(LibraryRow, {
        props: { title: 'Sales widget', subtitle: 'Edited 5m ago', layout: 'tile' },
        slots: { actions: () => h('button', { 'data-test': 'add' }, 'add') }
      })
      expect(wrapper.text()).toContain('Sales widget')
      expect(wrapper.text()).toContain('Edited 5m ago')
      expect(wrapper.find('[data-test="add"]').exists()).toBe(true)
      // No grip handle on a tile: the whole card is the drag target.
      expect(wrapper.html()).not.toContain('i-lucide-grip-vertical')

      await wrapper.find('span.text-highlighted').trigger('dblclick')
      await wrapper.vm.$nextTick()
      const input = wrapper.find('input')
      await input.setValue('Renamed in the grid')
      await input.trigger('keydown.enter')
      expect(wrapper.emitted('rename')).toEqual([['Renamed in the grid']])
    })

    it('shows the thumbnail as the card banner, and the fallback icon without one', async () => {
      const withThumb = await mountSuspended(LibraryRow, {
        props: { title: 'Has preview', layout: 'tile', preview: true, thumbnail: 'data:image/png;base64,x' }
      })
      expect(withThumb.find('img').attributes('src')).toBe('data:image/png;base64,x')

      const withoutThumb = await mountSuspended(LibraryRow, {
        props: { title: 'No preview', layout: 'tile', icon: 'i-lucide-link' }
      })
      expect(withoutThumb.find('img').exists()).toBe(false)
      expect(withoutThumb.html()).toContain('i-lucide-link')
    })

    it('renders a #media slot instead of the default banner (screens/workspaces wireframes)', async () => {
      const wrapper = await mountSuspended(LibraryRow, {
        props: { title: 'Trading screen', layout: 'tile', thumbnail: 'data:image/png;base64,x' },
        slots: { media: () => h('div', { 'data-test': 'wireframe' }) }
      })
      expect(wrapper.find('[data-test="wireframe"]').exists()).toBe(true)
      expect(wrapper.find('img').exists()).toBe(false)
    })

    it('emits dragstart from the card itself', async () => {
      const wrapper = await mountSuspended(LibraryRow, {
        props: { title: 'Draggable tile', layout: 'tile' }
      })
      await wrapper.find('div[draggable]').trigger('dragstart')
      expect(wrapper.emitted('dragstart')).toBeTruthy()
    })
  })

  // The row shape gained the same #media slot so a screen/workspace keeps its
  // wireframe when the panel is too narrow for the grid.
  it('renders a #media banner above the strip in row layout', async () => {
    const wrapper = await mountSuspended(LibraryRow, {
      props: { title: 'Trading screen', subtitle: '4 widgets' },
      slots: { media: () => h('div', { 'data-test': 'wireframe' }) }
    })
    expect(wrapper.find('[data-test="wireframe"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Trading screen')
    expect(wrapper.text()).toContain('4 widgets')
  })
})
