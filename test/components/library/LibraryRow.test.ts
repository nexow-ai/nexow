import { describe, it, expect, vi } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryRow from '~/components/library/LibraryRow.vue'

// LibraryRow is three shapes of the same item: a widget's 9:16 phone card, and,
// for screens / workspaces / groups, a dense line for a slim panel or a card for a
// wide one. All carry the same props, slots and events. A tile without a capture
// is a short glyph strip, not an 80px empty frame.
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

  describe('as a tile', () => {
    const tile = (props: Record<string, unknown> = {}, slots = {}) =>
      row({ layout: 'tile', ...props }, slots)

    it('is a card, not a line', async () => {
      const wrapper = await tile()

      expect(wrapper.find('.lib-tile').exists()).toBe(true)
      expect(wrapper.find('.lib-line').exists()).toBe(false)
    })

    // The whole reason a wide panel of uncaptured widgets is still a library:
    // the banner collapses to a short glyph strip instead of an 80px grey box.
    it('keeps an uncaptured banner short, and grows it for a thumbnail or #thumb', async () => {
      expect((await tile()).find('.lib-tile__media').classes()).toContain('h-10')
      expect((await tile({ thumbnail: 'data:image/png;base64,x' })).find('.lib-tile__media').classes()).toContain('h-20')
      expect((await tile({}, { thumb: () => h('div', { 'data-test': 'wire' }) })).find('.lib-tile__media').classes())
        .toContain('h-20')
    })

    it('prints the long stamp under the title, not the abbreviation', async () => {
      const wrapper = await tile({ subtitle: '6m', subtitleHint: 'edited 6m ago' })

      expect(wrapper.text()).toContain('edited 6m ago')
      expect(wrapper.find('.lib-line__stamp').exists()).toBe(false)
    })

    it('keeps the meta line and the #meta slot under the title', async () => {
      const wrapper = await tile(
        { meta: '3 widgets · mosaic' },
        { meta: () => h('span', { 'data-test': 'category' }, 'Markets') }
      )

      expect(wrapper.text()).toContain('3 widgets · mosaic')
      expect(wrapper.find('[data-test="category"]').exists()).toBe(true)
    })

    it('opens the preview from the banner, and falls back to a glyph without one', async () => {
      const withThumb = await tile({ thumbnail: 'data:image/png;base64,x' })
      expect(withThumb.find('button.lib-tile__thumb').exists()).toBe(true)
      expect(withThumb.findComponent({ name: 'UPopover' }).exists()).toBe(true)

      const without = await tile({ icon: 'i-lucide-message-square-dashed' })
      expect(without.find('button.lib-tile__thumb').exists()).toBe(false)
      expect(without.findComponent({ name: 'UPopover' }).exists()).toBe(false)
      expect(without.html()).toContain('i-lucide-message-square-dashed')
    })

    it('marks a selected card', async () => {
      expect((await tile({ selected: true })).find('.lib-tile--selected').exists()).toBe(true)
      expect((await tile()).find('.lib-tile--selected').exists()).toBe(false)
    })

    it('keeps rename and drag on the card', async () => {
      const wrapper = await tile()
      await wrapper.find('span.text-highlighted').trigger('dblclick')
      await wrapper.vm.$nextTick()
      const input = wrapper.find('input')
      await input.setValue('Renamed on a card')
      await input.trigger('keydown.enter')
      expect(wrapper.emitted('rename')).toEqual([['Renamed on a card']])

      await wrapper.find('div[draggable]').trigger('dragstart')
      expect(wrapper.emitted('dragstart')).toBeTruthy()
    })
  })

  // A widget is the 9:16 phone card every widget gallery wears: its capture fills
  // it, fitted over a blur of itself, and the title, stamp and actions sit on the
  // frosted glass.
  describe('as a phone card', () => {
    const phone = (props: Record<string, unknown> = {}, slots = {}) => row({ layout: 'phone', ...props }, slots)

    it('is a 9:16 card with the details on its glass', async () => {
      const wrapper = await phone({ subtitle: '6m', subtitleHint: 'edited 6m ago' }, {
        actions: () => h('button', { 'data-test': 'add' }, 'add')
      })

      const card = wrapper.find('[data-testid="library-phone-card"]')
      expect(card.classes()).toEqual(expect.arrayContaining(['phone-card', 'aspect-[9/16]']))
      expect(wrapper.find('.lib-line').exists()).toBe(false)
      expect(wrapper.find('.lib-tile').exists()).toBe(false)
      const glass = wrapper.find('.phone-glass')
      expect(glass.text()).toContain('Fed Rate Probability')
      expect(glass.text()).toContain('edited 6m ago')
      expect(glass.find('[data-test="add"]').exists()).toBe(true)
    })

    it('fits a capture over a blur of itself, and draws art without one', async () => {
      const bare = await phone({ icon: 'i-lucide-gauge' })
      expect(bare.find('[data-testid="library-phone-art"]').exists()).toBe(true)
      expect(bare.html()).toContain('i-lucide-gauge')

      const captured = await phone({ thumbnail: 'data:image/png;base64,x' })
      expect(captured.find('[data-testid="library-phone-art"]').exists()).toBe(false)
      expect(captured.find('img.phone-backdrop').attributes('src')).toBe('data:image/png;base64,x')
      expect(captured.find('img[alt="Fed Rate Probability"]').classes()).toContain('object-contain')
    })

    it('opens a #preview from the mark when there is no capture', async () => {
      const wrapper = await phone({}, {
        thumb: () => h('span', { 'data-test': 'site' }),
        preview: () => h('span', 'the site')
      })

      const mark = wrapper.find('button.lib-phone__site')
      expect(mark.attributes('aria-label')).toBe('Show a preview of Fed Rate Probability')
      expect(mark.find('[data-test="site"]').exists()).toBe(true)
    })

    it('wears the version, or the badge in its place', async () => {
      expect((await phone({ version: 1 })).find('.phone-badge').exists()).toBe(false)
      expect((await phone({ version: 3 })).find('.phone-badge').text()).toBe('v3')
      const draft = await phone({ version: 3, badge: 'Draft', badgeClass: 'text-warning' })
      expect(draft.find('.phone-badge').text()).toBe('Draft')
      expect(draft.find('.phone-badge .text-warning').exists()).toBe(true)
    })

    it('marks a selected card', async () => {
      const wrapper = await phone({ selected: true })
      expect(wrapper.find('[data-testid="library-phone-card"]').classes()).toContain('lib-phone--selected')
    })

    it('keeps rename and drag on the card', async () => {
      const wrapper = await phone()

      await wrapper.find('.phone-glass span.text-white').trigger('dblclick')
      await wrapper.vm.$nextTick()
      const input = wrapper.find('input')
      await input.setValue('Renamed on the card')
      await input.trigger('keydown.enter')
      expect(wrapper.emitted('rename')).toEqual([['Renamed on the card']])

      await wrapper.find('div[draggable]').trigger('dragstart')
      expect(wrapper.emitted('dragstart')).toBeTruthy()
    })
  })
})
