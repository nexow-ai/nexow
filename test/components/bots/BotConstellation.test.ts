import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotConstellation from '~/components/bots/mission-control/BotConstellation.vue'
import type { BotRow } from '~/composables/bots/useBots'

// A minimal BotRow the constellation reads from (id, title, enabled, last_status,
// schedule, spec, created_at). Cast loosely — the component only touches these.
function bot(partial: Partial<BotRow> & { id: string }): BotRow {
  return {
    id: partial.id,
    title: partial.title ?? partial.id,
    enabled: partial.enabled ?? true,
    last_status: partial.last_status ?? 'ok',
    schedule: partial.schedule ?? '15m',
    spec: partial.spec ?? { processor: 'threshold', source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' }, params: {}, signal: { topic: 'alert' } },
    created_at: partial.created_at ?? '2026-07-01T00:00:00.000Z'
  } as unknown as BotRow
}

const fleet = (n: number): BotRow[] =>
  Array.from({ length: n }, (_, i) => bot({ id: `bot-${i}`, title: `Bot ${i}`, created_at: `2026-07-0${(i % 9) + 1}T00:00:00.000Z` }))

describe('BotConstellation', () => {
  it('renders one organism per bot', async () => {
    const wrapper = await mountSuspended(BotConstellation, { props: { bots: fleet(12), selectedId: null } })
    expect(wrapper.findAll('button[aria-pressed]')).toHaveLength(12)
  })

  it('marks the selected bot', async () => {
    const bots = fleet(4)
    const wrapper = await mountSuspended(BotConstellation, { props: { bots, selectedId: 'bot-2' } })
    expect(wrapper.findAll('.node-dot.is-selected')).toHaveLength(1)
  })

  it('emits select with the bot id when an organism is clicked', async () => {
    const bots = [bot({ id: 'alpha', title: 'Alpha' })]
    const wrapper = await mountSuspended(BotConstellation, { props: { bots, selectedId: null } })
    await wrapper.get('button[aria-label="Alpha"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['alpha'])
  })

  it('reflects health: enabled=ok is alive, disabled is paused', async () => {
    const bots = [
      bot({ id: 'live', title: 'Live', enabled: true, last_status: 'ok' }),
      bot({ id: 'off', title: 'Off', enabled: false })
    ]
    const wrapper = await mountSuspended(BotConstellation, { props: { bots, selectedId: null } })
    expect(wrapper.find('.is-ok').exists()).toBe(true)
    expect(wrapper.find('.is-paused').exists()).toBe(true)
    // The alive one carries the pulsing class; the paused one does not.
    expect(wrapper.findAll('.node-dot.is-alive')).toHaveLength(1)
  })
})
