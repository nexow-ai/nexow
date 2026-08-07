// The Mission Control KPI strip. Pure presentation over deriveFleetStats(), so
// what it owns is the READING: which numbers are alarming, and which tile earns
// its space at all.
//
// The "Needs you" tile only appears when there is something to act on. A
// permanent "0" would be noise in a strip whose entire job is to make a real one
// impossible to miss.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotsStatBar from '~/components/bots/mission-control/BotsStatBar.vue'
import type { FleetStats } from '~/bots/fleetStats'

function stats(over: Partial<FleetStats> = {}): FleetStats {
  return {
    activeBots: 0,
    runs24h: 0,
    signals24h: 0,
    errorRatePct: 0,
    needsAttention: 0,
    nextHeartbeatMs: null,
    ...over
  } as FleetStats
}

const mount = (over: Partial<FleetStats> = {}) =>
  mountSuspended(BotsStatBar, { props: { stats: stats(over) } })

const tiles = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('.kpi')
const tile = (w: Awaited<ReturnType<typeof mount>>, label: string) =>
  tiles(w).find(t => t.text().includes(label))!

describe('BotsStatBar', () => {
  it('shows the fleet headline numbers', async () => {
    const wrapper = await mount({ activeBots: 4, runs24h: 128, signals24h: 37 })

    expect(tile(wrapper, 'Active').text()).toContain('4')
    expect(tile(wrapper, 'Runs · 24h').text()).toContain('128')
    expect(tile(wrapper, 'Signals · 24h').text()).toContain('37')
  })

  describe('the live pulse', () => {
    // A green dot that pulses whether or not anything is running would stop
    // meaning "the fleet is awake".
    it('pulses only while bots are actually active', async () => {
      const live = await mount({ activeBots: 2 })
      expect(live.find('.animate-ping').exists()).toBe(true)
      expect(live.find('.bg-success').exists()).toBe(true)

      const idle = await mount()
      expect(idle.find('.animate-ping').exists()).toBe(false)
      expect(idle.find('.bg-muted').exists()).toBe(true)
    })
  })

  describe('the error rate', () => {
    // A clean fleet reads as neutral; any failure at all turns the tile red,
    // because "a few percent" of automated trades is not a rounding error.
    it('stays neutral at zero and turns red above it', async () => {
      const clean = await mount()
      expect(clean.find('.text-error').exists()).toBe(false)
      expect(tile(clean, 'Error rate').text()).toContain('0%')

      const failing = await mount({ errorRatePct: 12 })
      expect(failing.find('.text-error').exists()).toBe(true)
    })

    // Rounding 0.4% to "0%" would show a clean fleet that is quietly failing;
    // below ten percent the tile keeps a decimal.
    it('keeps a decimal on a small but non-zero rate', async () => {
      const wrapper = await mount({ errorRatePct: 0.4 })

      expect(tile(wrapper, 'Error rate').text()).toContain('0.4%')
    })

    it('rounds a large rate to a whole number', async () => {
      const wrapper = await mount({ errorRatePct: 42.7 })

      expect(tile(wrapper, 'Error rate').text()).toContain('43%')
    })

    it('keeps a decimal right up to the ten percent boundary', async () => {
      const wrapper = await mount({ errorRatePct: 9.9 })

      expect(tile(wrapper, 'Error rate').text()).toContain('9.9%')
    })
  })

  describe('the attention tile', () => {
    // A permanent "0" is noise in a strip meant to surface a real one.
    it('is absent when nothing needs the user', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('Needs you')
    })

    it('appears, counted and warning-coloured, when something does', async () => {
      const wrapper = await mount({ needsAttention: 3 })
      const attention = tile(wrapper, 'Needs you')

      expect(attention.text()).toContain('3')
      expect(attention.classes()).toContain('border-warning/50')
      expect(attention.find('.text-warning').exists()).toBe(true)
    })
  })

  describe('the heartbeat countdown', () => {
    it.each([
      [null, '—'],
      [0, 'due'],
      [-5_000, 'due'],
      [45_000, '45s'],
      [125_000, '2m 05s'],
      [7_200_000, '2h 0m']
    ])('renders %s as %s', async (nextHeartbeatMs, expected) => {
      const wrapper = await mount({ nextHeartbeatMs })

      expect(tile(wrapper, 'Next heartbeat').text()).toContain(expected)
    })

    // The countdown ticks every second; a proportional font makes the whole
    // strip jitter as the digits change width.
    it('uses tabular figures so the strip does not jitter', async () => {
      const wrapper = await mount({ nextHeartbeatMs: 45_000 })

      expect(tile(wrapper, 'Next heartbeat').find('.tabular-nums').exists()).toBe(true)
    })
  })

  it('shows five tiles on a healthy fleet and six when attention is needed', async () => {
    expect(tiles(await mount())).toHaveLength(5)
    expect(tiles(await mount({ needsAttention: 1 }))).toHaveLength(6)
  })
})
