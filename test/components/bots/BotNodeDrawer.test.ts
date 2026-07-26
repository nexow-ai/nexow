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

  describe('database output', () => {
    const dbConn = {
      id: 'conn-1',
      providerId: 'postgres',
      label: 'Warehouse',
      environment: null,
      accountId: null,
      createdAt: '2026-07-26T00:00:00Z'
    }

    it('asks for a database connection first, and holds the switch until there is one', async () => {
      const wrapper = await mountSuspended(BotNodeDrawer, { props: { ...base, node: 'out-db' } })
      expect(wrapper.text()).toContain('Enable a database')
      expect(wrapper.find('button[role="switch"]').attributes('disabled')).toBeDefined()
    })

    it('offers only database connections here — a broker is not a destination', async () => {
      const broker = { ...dbConn, id: 'conn-2', providerId: 'oanda', label: 'OANDA demo' }
      const wrapper = await mountSuspended(BotNodeDrawer, {
        props: { ...base, connections: [dbConn, broker], node: 'out-db' }
      })
      expect(wrapper.text()).not.toContain('Enable a database')
      expect(wrapper.text()).not.toContain('OANDA demo')
    })

    it('emits a dbSink patch when the table is typed', async () => {
      const wrapper = await mountSuspended(BotNodeDrawer, {
        props: { ...base, connections: [dbConn], node: 'out-db' }
      })
      await wrapper.find('input[placeholder="bot_signals"]').setValue('analytics.signals')
      const patches = wrapper.emitted('patch') as Array<[{ dbSink?: { table?: string } }]>
      expect(patches?.at(-1)?.[0].dbSink?.table).toBe('analytics.signals')
    })

    it('rejects a table name that could not be safely quoted', async () => {
      const builder = { ...emptyBuilder(), dbSink: { connectionId: 'conn-1', table: 'sig; drop table users' } }
      const wrapper = await mountSuspended(BotNodeDrawer, {
        props: { builder, connections: [dbConn], node: 'out-db' }
      })
      expect(wrapper.text()).toContain('letters, digits and underscores')
      expect(wrapper.find('button[role="switch"]').attributes('disabled')).toBeDefined()
    })

    it('wires the output once a connection and a valid table are set', async () => {
      const builder = { ...emptyBuilder(), dbSink: { connectionId: 'conn-1', table: 'bot_signals' } }
      const wrapper = await mountSuspended(BotNodeDrawer, {
        props: { builder, connections: [dbConn], node: 'out-db' }
      })
      // The CREATE TABLE for the picked venue is offered, so the shape isn't a guess.
      expect(wrapper.text()).toContain('jsonb')
      const sw = wrapper.find('button[role="switch"]')
      expect(sw.attributes('disabled')).toBeUndefined()
      await sw.trigger('click')
      expect(wrapper.emitted('toggleDelivery')?.[0]).toEqual(['db'])
    })
  })
})
