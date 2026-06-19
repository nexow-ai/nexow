import { describe, it, expect } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryRow from '~/components/ui/LibraryRow.vue'

// LibraryRow wraps EditableLabel + a grip handle + a hover rename pencil + an
// #actions slot. It emits 'rename' (the committed title) and 'dragstart'.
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

  it('the rename pencil button starts editing the title', async () => {
    const wrapper = await mountSuspended(LibraryRow, {
      props: { title: 'Pencil me' }
    })
    expect(wrapper.find('input').exists()).toBe(false)

    const rename = wrapper.find('button[aria-label="Rename"]')
    expect(rename.exists()).toBe(true)
    await rename.trigger('click')

    expect(wrapper.find('input').exists()).toBe(true)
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
})
