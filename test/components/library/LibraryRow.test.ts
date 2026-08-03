import { describe, it, expect, vi } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryRow from '~/components/library/LibraryRow.vue'

// LibraryRow is ONE shape — the dense line every tab of the widgets panel is made
// of. Its whole point is that an item costs one line whether or not it has a
// preview: what a capture (or a wireframe, or a site's mark) exists for lives in a
// popover on the 28px thumbnail rather than in a banner that would be an empty
// grey box for most items.
describe('LibraryRow', () => {
  const row = (props: Record<string, unknown> = {}, slots = {}) =>
    mountSuspended(LibraryRow, { props: { title: 'Fed Rate Probability', ...props }, slots })

  it('keeps the title, the stamp, #actions and rename on one line', async () => {
    const wrapper = await row({ subtitle: '6m' }, { actions: () => h('button', { 'data-test': 'add' }, 'add') })

    expect(wrapper.text()).toContain('Fed Rate Probability')
    expect(wrapper.text()).toContain('6m')
    expect(wrapper.find('[data-test="add"]').exists()).toBe(true)
    // No grip handle: the whole line is the drag target.
    expect(wrapper.html()).not.toContain('i-lucide-grip-vertical')

    await wrapper.find('span.text-highlighted').trigger('dblclick')
    await wrapper.vm.$nextTick()
    const input = wrapper.find('input')
    await input.setValue('Renamed in the list')
    await input.trigger('keydown.enter')
    expect(wrapper.emitted('rename')).toEqual([['Renamed in the list']])
  })

  it('omits the stamp element when there is no subtitle', async () => {
    const wrapper = await row()

    expect(wrapper.find('.lib-line__stamp').exists()).toBe(false)
  })

  // The column is abbreviated hard to stay narrow, so the phrase it stands for
  // has to be recoverable without leaving the list.
  it('spells the stamp out on hover', async () => {
    const wrapper = await row({ subtitle: '6m', subtitleHint: 'edited 6m ago' })

    expect(wrapper.find('.lib-line__stamp').attributes('title')).toBe('edited 6m ago')
  })

  // The middle column says what the item IS. It truncates rather than pushing the
  // title, which is what the list is scanned by.
  it('renders the meta column, spelled out on hover when it truncates', async () => {
    const wrapper = await row({ meta: '3 widgets · mosaic', metaHint: '3 widgets, mosaic layout' })

    expect(wrapper.text()).toContain('3 widgets · mosaic')
    expect(wrapper.find('span.truncate[title="3 widgets, mosaic layout"]').exists()).toBe(true)
  })

  it('renders the #lead and #meta slots', async () => {
    const wrapper = await row({}, {
      lead: () => h('button', { 'data-test': 'chevron' }),
      meta: () => h('span', { 'data-test': 'category' }, 'Markets')
    })

    expect(wrapper.find('[data-test="chevron"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Markets')
  })

  // The capture stays a 28px thumbnail on the line and becomes the button that
  // opens the full-size preview — on CLICK, so touch can reach it at all.
  it('makes the thumbnail a preview button, and falls back to a glyph without one', async () => {
    const withThumb = await row({ thumbnail: 'data:image/png;base64,x' })
    expect(withThumb.findComponent({ name: 'UPopover' }).props('mode')).toBe('click')
    expect(withThumb.find('button.lib-line__thumb').exists()).toBe(true)
    expect(withThumb.find('img').attributes('src')).toBe('data:image/png;base64,x')

    // Nothing to preview: a plain box, so it never advertises what it can't do.
    const withoutThumb = await row({ icon: 'i-lucide-message-square-dashed' })
    expect(withoutThumb.findComponent({ name: 'UPopover' }).exists()).toBe(false)
    expect(withoutThumb.find('button.lib-line__thumb').exists()).toBe(false)
    expect(withoutThumb.find('img').exists()).toBe(false)
    expect(withoutThumb.html()).toContain('i-lucide-message-square-dashed')
  })

  // What a screen, a workspace or an embedded site puts in the box instead of a
  // capture (a wireframe, a favicon). A #preview slot alone is enough to make the
  // box a button — that is the case of an item with no raster at all.
  it('takes a #thumb slot in the box, and a #preview slot behind it', async () => {
    const wrapper = await row({}, {
      thumb: () => h('div', { 'data-test': 'wireframe' }),
      preview: () => h('div', { 'data-test': 'big-wireframe' })
    })

    expect(wrapper.find('[data-test="wireframe"]').exists()).toBe(true)
    expect(wrapper.find('button.lib-line__thumb').exists()).toBe(true)
  })

  it('leaves the box unclickable when a #thumb has nothing behind it', async () => {
    const wrapper = await row({}, { thumb: () => h('div', { 'data-test': 'mark' }) })

    expect(wrapper.find('[data-test="mark"]').exists()).toBe(true)
    expect(wrapper.find('button.lib-line__thumb').exists()).toBe(false)
  })

  // In a selection mode a click on the line means "tick this". Asking to see an
  // item must not also pick it, so the trigger stops the click.
  it('keeps the preview click off the line', async () => {
    const onClick = vi.fn()
    const wrapper = await mountSuspended({
      components: { LibraryRow },
      setup: () => ({ onClick }),
      template: `<div @click="onClick"><LibraryRow title="Fed" thumbnail="data:image/png;base64,x" /></div>`
    })

    await wrapper.find('button.lib-line__thumb').trigger('click')
    expect(onClick).not.toHaveBeenCalled()

    // The rest of the line still reaches the parent.
    await wrapper.find('span.text-highlighted').trigger('click')
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  // v1 is every widget's starting point — a column of "v1" says nothing.
  it('shows the version chip only past the first version', async () => {
    expect((await row({ version: 3 })).find('.lib-line__version').text()).toBe('v3')
    expect((await row({ version: 1 })).find('.lib-line__version').exists()).toBe(false)
  })

  it('gives the badge that column instead when there is one', async () => {
    const wrapper = await row({ version: 3, badge: 'Draft' })

    expect(wrapper.find('.lib-line__badge').text()).toBe('Draft')
    expect(wrapper.find('.lib-line__version').exists()).toBe(false)
  })

  it('emits dragstart from the line itself', async () => {
    const wrapper = await row()
    await wrapper.find('div[draggable]').trigger('dragstart')
    expect(wrapper.emitted('dragstart')).toBeTruthy()
  })

  // A ticked line has to stay ticked while the pointer is on it — the hover tint
  // and the selection tint are the same CSS property.
  it('marks a selected line', async () => {
    expect((await row({ selected: true })).find('.lib-line--selected').exists()).toBe(true)
    expect((await row()).find('.lib-line--selected').exists()).toBe(false)
  })
})
