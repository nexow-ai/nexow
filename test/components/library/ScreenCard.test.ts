import { describe, it, expect } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ScreenCard from '~/components/library/ScreenCard.vue'

// One screen in the Screens tab: a 16:10 card wearing the screen's live picture,
// with its name, count and actions on the glass. No picture yet → generated art.
describe('LibraryScreenCard', () => {
  const card = (props: Record<string, unknown> = {}, slots = {}) =>
    mountSuspended(ScreenCard, { props: { title: 'Markets', ...props }, slots })

  const PICTURE = 'data:image/jpeg;base64,c2hvdA=='

  it('fills the card with the screen\'s picture', async () => {
    const wrapper = await card({ picture: PICTURE, meta: '6 widgets' })

    expect(wrapper.find('[data-testid="library-screen-picture"]').attributes('src')).toBe(PICTURE)
    expect(wrapper.find('[data-testid="library-screen-art"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Markets')
    expect(wrapper.text()).toContain('6 widgets')
  })

  it('stands generated art in for a screen with no picture yet', async () => {
    const wrapper = await card()

    expect(wrapper.find('[data-testid="library-screen-picture"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="library-screen-art"]').exists()).toBe(true)
  })

  it('marks the current screen', async () => {
    expect((await card()).find('[data-testid="library-screen-current"]').exists()).toBe(false)

    const current = await card({ current: true })
    expect(current.find('[data-testid="library-screen-current"]').text()).toBe('Current')
    expect(current.classes()).toContain('screen-card--current')
  })

  it('shimmers while a shot is being taken, and pulses once a new one lands', async () => {
    expect((await card({ shooting: true })).find('[data-testid="library-screen-shooting"]').exists()).toBe(true)
    expect((await card({ fresh: true })).classes()).toContain('lib-thumb-fresh')
  })

  it('opens the screen from its picture', async () => {
    const wrapper = await card({ openLabel: 'Go to screen' })
    await wrapper.find('button[aria-label="Go to screen"]').trigger('click')

    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  // A saved screen is not on any canvas: its picture opens enlarged instead.
  it('enlarges the picture instead of opening, with zoom', async () => {
    const wrapper = await card({ picture: PICTURE, zoom: true, openLabel: 'Go to screen' })

    expect(wrapper.find('[data-testid="library-screen-open"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Show a preview of Markets"]').exists()).toBe(true)
  })

  it('renames in place and carries the actions', async () => {
    const wrapper = await card({}, { actions: () => h('button', { 'data-test': 'save' }, 'save') })

    expect(wrapper.find('[data-test="save"]').exists()).toBe(true)
    await wrapper.find('span.font-semibold').trigger('dblclick')
    await wrapper.vm.$nextTick()
    const input = wrapper.find('input')
    await input.setValue('Desk')
    await input.trigger('keydown.enter')
    expect(wrapper.emitted('rename')).toEqual([['Desk']])
  })

  it('flags a screen changed since its picture', async () => {
    expect((await card()).find('[data-testid="library-screen-outdated"]').exists()).toBe(false)
    const outdated = await card({ picture: PICTURE, outdated: true })
    expect(outdated.find('[data-testid="library-screen-outdated"]').attributes('aria-label'))
      .toBe('Changed since this picture was taken')
  })

  // A phone shows its own portrait shots on portrait cards.
  it('takes the device\'s shape', async () => {
    expect((await card()).classes()).toContain('aspect-[16/10]')
    const portrait = await card({ shape: 'portrait' })
    expect(portrait.classes()).toContain('aspect-[9/16]')
    expect(portrait.attributes('data-shape')).toBe('portrait')
  })

  // A workspace hands its own picture layer (a mosaic) in.
  it('lets the #picture slot replace the picture and the art', async () => {
    const wrapper = await card({ picture: PICTURE }, { picture: () => h('div', { 'data-test': 'mosaic' }) })
    expect(wrapper.find('[data-test="mosaic"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="library-screen-picture"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="library-screen-art"]').exists()).toBe(false)
  })
})
