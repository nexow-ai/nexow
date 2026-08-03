import { describe, it, expect, vi } from 'vitest'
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

  // layout="list" is the dense line the Library tab uses at every width. Its whole
  // point is that an item costs one line whether or not it has a capture: the
  // preview lives in a hover card on the thumbnail rather than in a media banner
  // that would be an empty grey box for most saved widgets.
  describe('list layout', () => {
    const list = (props: Record<string, unknown> = {}, slots = {}) =>
      mountSuspended(LibraryRow, { props: { title: 'Fed Rate Probability', layout: 'list', ...props }, slots })

    it('keeps the title, subtitle, #actions and rename on one line', async () => {
      const wrapper = await list({ subtitle: '6m' }, { actions: () => h('button', { 'data-test': 'add' }, 'add') })

      expect(wrapper.text()).toContain('Fed Rate Probability')
      expect(wrapper.text()).toContain('6m')
      expect(wrapper.find('[data-test="add"]').exists()).toBe(true)
      // No grip: the whole line is the drag target, as on a tile.
      expect(wrapper.html()).not.toContain('i-lucide-grip-vertical')

      await wrapper.find('span.text-highlighted').trigger('dblclick')
      await wrapper.vm.$nextTick()
      const input = wrapper.find('input')
      await input.setValue('Renamed in the list')
      await input.trigger('keydown.enter')
      expect(wrapper.emitted('rename')).toEqual([['Renamed in the list']])
    })

    // The column is abbreviated hard to stay narrow, so the phrase it stands for
    // has to be recoverable without leaving the list.
    it('spells the stamp out on hover', async () => {
      const wrapper = await list({ subtitle: '6m', subtitleHint: 'edited 6m ago' })

      expect(wrapper.find('.lib-line__stamp').attributes('title')).toBe('edited 6m ago')
    })

    it('renders the #lead and #meta columns', async () => {
      const wrapper = await list({}, {
        lead: () => h('button', { 'data-test': 'chevron' }),
        meta: () => h('span', { 'data-test': 'category' }, 'Markets')
      })

      expect(wrapper.find('[data-test="chevron"]').exists()).toBe(true)
      expect(wrapper.text()).toContain('Markets')
    })

    // The capture stays a 28px thumbnail on the line and becomes the button that
    // opens the full-size preview — on CLICK, so touch can reach it at all.
    it('makes the thumbnail a preview button, and falls back to a glyph without one', async () => {
      const withThumb = await list({ preview: true, thumbnail: 'data:image/png;base64,x' })
      expect(withThumb.findComponent({ name: 'UPopover' }).props('mode')).toBe('click')
      expect(withThumb.find('button.lib-line__thumb').exists()).toBe(true)
      expect(withThumb.find('img').attributes('src')).toBe('data:image/png;base64,x')

      // Nothing to preview: a plain box, so it never advertises what it can't do.
      const withoutThumb = await list({ preview: true, icon: 'i-lucide-message-square-dashed' })
      expect(withoutThumb.findComponent({ name: 'UPopover' }).exists()).toBe(false)
      expect(withoutThumb.find('button.lib-line__thumb').exists()).toBe(false)
      expect(withoutThumb.find('img').exists()).toBe(false)
      expect(withoutThumb.html()).toContain('i-lucide-message-square-dashed')
    })

    // In a selection mode a click on the line means "tick this". Asking to see a
    // widget must not also pick it, so the trigger stops the click.
    it('keeps the preview click off the line', async () => {
      const onClick = vi.fn()
      const wrapper = await mountSuspended({
        components: { LibraryRow },
        setup: () => ({ onClick }),
        template: `<div @click="onClick"><LibraryRow title="Fed" layout="list" preview thumbnail="data:image/png;base64,x" /></div>`
      })

      await wrapper.find('button.lib-line__thumb').trigger('click')
      expect(onClick).not.toHaveBeenCalled()

      // The rest of the line still reaches the parent.
      await wrapper.find('span.text-highlighted').trigger('click')
      expect(onClick).toHaveBeenCalledTimes(1)
    })

    // v1 is every widget's starting point — a column of "v1" says nothing.
    it('shows the version chip only past the first version', async () => {
      expect((await list({ version: 3 })).find('.lib-line__version').text()).toBe('v3')
      expect((await list({ version: 1 })).find('.lib-line__version').exists()).toBe(false)
    })

    it('gives the badge that column instead when there is one', async () => {
      const wrapper = await list({ version: 3, badge: 'Draft' })

      expect(wrapper.find('.lib-line__badge').text()).toBe('Draft')
      expect(wrapper.find('.lib-line__version').exists()).toBe(false)
    })

    it('emits dragstart from the line itself', async () => {
      const wrapper = await list()
      await wrapper.find('div[draggable]').trigger('dragstart')
      expect(wrapper.emitted('dragstart')).toBeTruthy()
    })

    // A ticked line has to stay ticked while the pointer is on it — the hover tint
    // and the selection tint are the same CSS property.
    it('marks a selected line', async () => {
      expect((await list({ selected: true })).find('.lib-line--selected').exists()).toBe(true)
      expect((await list()).find('.lib-line--selected').exists()).toBe(false)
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
