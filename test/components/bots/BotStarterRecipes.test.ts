import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotStarterRecipes from '~/components/bots/BotStarterRecipes.vue'

describe('BotStarterRecipes', () => {
  it('renders ready recipes and emits apply with a filled builder', async () => {
    const wrapper = await mountSuspended(BotStarterRecipes, {
      props: { connections: [] }
    })

    expect(wrapper.text()).toContain('Try a ready recipe')
    expect(wrapper.text()).toContain('BTC drop alert')
    expect(wrapper.text()).not.toContain('New OANDA trade')

    const first = wrapper.findAll('button').find((b) => b.text().includes('BTC drop alert'))
    expect(first).toBeTruthy()
    await first!.trigger('click')

    const applied = wrapper.emitted('apply')
    expect(applied).toHaveLength(1)
    const [builder, starter] = applied![0]! as [ { processor: string; title: string }, { id: string } ]
    expect(starter.id).toBe('btcDrop')
    expect(builder.processor).toBe('change')
    expect(builder.title).toContain('BTC')
  })

  it('shows the account recipe when an OANDA cloud connection is present', async () => {
    const wrapper = await mountSuspended(BotStarterRecipes, {
      props: { connections: [{ id: 'c1', providerId: 'oanda', accountId: 'a1' }] }
    })
    expect(wrapper.text()).toContain('New OANDA trade')
  })
})
