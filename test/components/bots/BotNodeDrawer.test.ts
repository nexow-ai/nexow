import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotNodeDrawer from '~/components/bots/BotNodeDrawer.vue'
import { emptyBuilder } from '~/bots/builder'
import type { Delivery } from '~/bots/contract'

const base = { builder: emptyBuilder(), connections: [] }

describe('BotNodeDrawer', () => {
  it('is collapsed with no content when nothing is selected', async () => {
    const wrapper = await mountSuspended(BotNodeDrawer, { props: { ...base, node: null } })
    expect(wrapper.find('.drawer--open').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('shows the processor config with its description and params', async () => {
    const wrapper = await mountSuspended(BotNodeDrawer, { props: { ...base, node: 'processor' } })
    expect(wrapper.find('.drawer--open').exists()).toBe(true)
    // threshold's description + a numeric param editor (value).
    expect(wrapper.text()).toContain('Fires when a price field crosses a fixed level.')
    expect(wrapper.find('input[type="number"]').exists()).toBe(true)
  })

  it('edits a source field and emits a source patch', async () => {
    const wrapper = await mountSuspended(BotNodeDrawer, { props: { ...base, node: 'source' } })
    const symbol = wrapper.find('input')
    await symbol.setValue('ETHUSDT')
    const patches = wrapper.emitted('patch') as Array<[{ source?: { symbol?: string } }]>
    expect(patches?.at(-1)?.[0].source?.symbol).toBe('ETHUSDT')
  })

  it('an inactive output can be wired via its switch, emitting toggleDelivery', async () => {
    // Default delivery is notify, so the Widgets (bus) output is unwired.
    const wrapper = await mountSuspended(BotNodeDrawer, { props: { ...base, node: 'out-bus' } })
    expect(wrapper.text()).toContain('Not wired')
    const sw = wrapper.find('button[role="switch"]')
    expect(sw.exists()).toBe(true)
    await sw.trigger('click')
    expect(wrapper.emitted('toggleDelivery')?.[0]).toEqual(['bus'])
  })

  it('the active (and only) output reads as delivering and shows the keep-one hint', async () => {
    const wrapper = await mountSuspended(BotNodeDrawer, { props: { ...base, node: 'out-notify' } })
    expect(wrapper.text()).toContain('Delivering here')
    // The last remaining output can't be un-wired.
    expect(wrapper.text()).toContain('Keep at least one output')
    expect(wrapper.find('button[role="switch"]').exists()).toBe(true)
  })

  it('a non-last active output can be un-wired, emitting toggleDelivery', async () => {
    const builder = { ...emptyBuilder(), delivery: ['notify', 'bus'] as Delivery[] }
    const wrapper = await mountSuspended(BotNodeDrawer, { props: { builder, connections: [], node: 'out-bus' } })
    expect(wrapper.text()).toContain('Delivering here')
    const sw = wrapper.find('button[role="switch"]')
    await sw.trigger('click')
    expect(wrapper.emitted('toggleDelivery')?.[0]).toEqual(['bus'])
  })

  it('shows the coming-soon note for the database output', async () => {
    const wrapper = await mountSuspended(BotNodeDrawer, { props: { ...base, node: 'out-db' } })
    expect(wrapper.text()).toContain('coming soon')
  })
})
