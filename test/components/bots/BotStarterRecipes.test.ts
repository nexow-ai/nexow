import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotStarterRecipes from '~/components/bots/BotStarterRecipes.vue'

describe('BotStarterRecipes', () => {
  it('renders both groups and emits apply with a filled builder', async () => {
    const wrapper = await mountSuspended(BotStarterRecipes, {
      props: { connections: [] }
    })

    expect(wrapper.text()).toContain('Start from a template')
    expect(wrapper.text()).toContain('BTC drop alert')
    // Connection-powered templates are always visible, even with no connections.
    expect(wrapper.text()).toContain('New trade alert')
    expect(wrapper.text()).toContain('Archive to your database')

    const first = wrapper.findAll('button').find((b) => b.text().includes('BTC drop alert'))
    expect(first).toBeTruthy()
    await first!.trigger('click')

    const applied = wrapper.emitted('apply')
    expect(applied).toHaveLength(1)
    const [builder, starter] = applied![0]! as [{ processor: string; title: string }, { id: string }]
    expect(starter.id).toBe('btcDrop')
    expect(builder.processor).toBe('change')
    expect(builder.title).toContain('BTC')
  })

  it('locked templates emit connect instead of apply', async () => {
    const wrapper = await mountSuspended(BotStarterRecipes, {
      props: { connections: [] }
    })
    const locked = wrapper.findAll('button[data-starter-locked]')
    expect(locked.length).toBeGreaterThanOrEqual(2)
    await locked[0]!.trigger('click')
    expect(wrapper.emitted('apply')).toBeUndefined()
    expect(wrapper.emitted('connect')?.[0]).toEqual(['account'])
  })

  it('a matching connection unlocks its template and threads the connection in', async () => {
    const wrapper = await mountSuspended(BotStarterRecipes, {
      props: { connections: [{ id: 'c1', providerId: 'oanda', accountId: 'a1' }] }
    })
    const card = wrapper.findAll('button').find((b) => b.text().includes('New trade alert'))
    expect(card!.attributes('data-starter-locked')).toBeUndefined()
    await card!.trigger('click')
    const applied = wrapper.emitted('apply')
    expect(applied).toHaveLength(1)
    const [builder] = applied![0]! as [{ source: { connectionId?: string } }]
    expect(builder.source.connectionId).toBe('c1')
  })
})
