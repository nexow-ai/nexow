// The run-history strip for one bot. It is read left-to-right as TIME, which is
// the one thing easy to get backwards: the store hands runs over newest-first
// (that is what a `order(created_at, desc).limit()` query returns), and the strip
// has to reverse them or the history reads right-to-left and every trend is
// inverted.
//
// It is also a picker — clicking a tick selects that run for the inspector — so
// the ticks have to stay wide enough to hit however many runs are on screen.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotRunSparkline from '~/components/bots/mission-control/BotRunSparkline.vue'
import type { RunRow } from '~/composables/bots/useBotRuns'

const run = (over: Partial<RunRow> = {}): RunRow =>
  ({ id: 'r1', status: 'ok', duration_ms: 100, ...over }) as RunRow

/** Newest-first, the way the store hands them over. */
const runs = (n: number, over: (i: number) => Partial<RunRow> = () => ({})) =>
  Array.from({ length: n }, (_, i) => run({ id: `r${i}`, ...over(i) }))

const mount = (props: { runs: RunRow[], selectedRunId?: string | null, max?: number }) =>
  mountSuspended(BotRunSparkline, { props })

const ticks = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('rect')

describe('BotRunSparkline', () => {
  // An empty strip is a rectangle of nothing; the cockpit shows its own empty
  // state instead.
  it('renders nothing for a bot that has never run', async () => {
    const wrapper = await mount({ runs: [] })

    expect(wrapper.find('svg').exists()).toBe(false)
  })

  it('draws one tick per run', async () => {
    const wrapper = await mount({ runs: runs(5) })

    expect(ticks(wrapper)).toHaveLength(5)
  })

  // The store is newest-first; unreversed, the strip would read right-to-left.
  it('lays the history out oldest to newest', async () => {
    const wrapper = await mount({
      runs: [run({ id: 'newest' }), run({ id: 'middle' }), run({ id: 'oldest' })]
    })

    await ticks(wrapper)[0]!.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['oldest']])

    await ticks(wrapper).at(-1)!.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['oldest'], ['newest']])
  })

  it('spreads the ticks evenly across the strip', async () => {
    const wrapper = await mount({ runs: runs(4) })
    const xs = ticks(wrapper).map(t => Number(t.attributes('x')))

    expect(xs).toEqual([0.6, 25.6, 50.6, 75.6])
  })

  // Colour is the dominant read — a red run has to be findable at a glance.
  it.each([
    ['ok', 'tick-ok'],
    ['error', 'tick-error'],
    ['skipped', 'tick-skipped']
  ] as const)('colours a %s run', async (status, cls) => {
    const wrapper = await mount({ runs: [run({ status })] })

    expect(ticks(wrapper)[0]!.classes()).toContain(cls)
  })

  describe('the height signal', () => {
    // Duration is secondary to status, so it is a subtle height difference rather
    // than a second colour axis — but a slow run should still stand taller.
    it('makes a slower run taller', async () => {
      const wrapper = await mount({
        runs: [run({ id: 'slow', duration_ms: 1000 }), run({ id: 'fast', duration_ms: 10 })]
      })
      // Reversed: fast is oldest (first), slow is newest (last).
      const [fast, slow] = ticks(wrapper).map(t => Number(t.attributes('height')))

      expect(slow!).toBeGreaterThan(fast!)
    })

    // Every tick has to remain visible; a fast run must not collapse to nothing.
    it('keeps a floor under even the fastest run', async () => {
      const wrapper = await mount({
        runs: [run({ id: 'slow', duration_ms: 5000 }), run({ id: 'instant', duration_ms: 0 })]
      })

      expect(Number(ticks(wrapper)[0]!.attributes('height'))).toBeGreaterThanOrEqual(40)
    })

    // Rows written before durations were recorded still have to draw.
    it('draws a run with no recorded duration', async () => {
      const wrapper = await mount({ runs: [run({ duration_ms: null })] })

      expect(Number(ticks(wrapper)[0]!.attributes('height'))).toBeGreaterThan(0)
    })

    // All-zero durations would otherwise divide by zero.
    it('survives a history where nothing took any time', async () => {
      const wrapper = await mount({ runs: runs(3, () => ({ duration_ms: 0 })) })
      const heights = ticks(wrapper).map(t => Number(t.attributes('height')))

      expect(heights.every(h => h === 40)).toBe(true)
    })
  })

  describe('picking a run', () => {
    it('reports the run that was clicked', async () => {
      const wrapper = await mount({ runs: [run({ id: 'a' }), run({ id: 'b' })] })

      await ticks(wrapper).at(-1)!.trigger('click')
      expect(wrapper.emitted('select')).toEqual([['a']])
    })

    it('marks the selected run', async () => {
      const wrapper = await mount({ runs: [run({ id: 'a' }), run({ id: 'b' })], selectedRunId: 'b' })

      expect(ticks(wrapper)[0]!.classes()).toContain('tick-sel')
      expect(ticks(wrapper)[1]!.classes()).not.toContain('tick-sel')
    })

    it('marks nothing when no run is selected', async () => {
      const wrapper = await mount({ runs: runs(3) })

      expect(wrapper.findAll('.tick-sel')).toHaveLength(0)
    })
  })

  describe('a long history', () => {
    // The strip is a fixed width; past its cap the ticks would be sub-pixel.
    it('shows only the most recent runs', async () => {
      const wrapper = await mount({ runs: runs(60) })

      expect(ticks(wrapper)).toHaveLength(28)
    })

    // Capping from the newest end: the cockpit is about what just happened.
    it('keeps the newest end of the history, not the oldest', async () => {
      const wrapper = await mount({ runs: [...runs(30)], max: 3 })

      // Newest-first input, so r0/r1/r2 are the newest three; reversed on screen.
      await ticks(wrapper).at(-1)!.trigger('click')
      expect(wrapper.emitted('select')).toEqual([['r0']])
    })

    it('honours a caller-supplied cap', async () => {
      const wrapper = await mount({ runs: runs(20), max: 5 })

      expect(ticks(wrapper)).toHaveLength(5)
    })

    // A hairline is unclickable; the strip is also the picker.
    it('keeps every tick wide enough to hit', async () => {
      const wrapper = await mount({ runs: runs(28) })

      for (const tick of ticks(wrapper)) {
        expect(Number(tick.attributes('width'))).toBeGreaterThanOrEqual(0.8)
      }
    })
  })

  // Stretched to the strip rather than letterboxed: the 0-100 space is a
  // coordinate system, not an aspect ratio.
  it('stretches its coordinate space to the strip', async () => {
    const wrapper = await mount({ runs: runs(3) })

    expect(wrapper.find('svg').attributes('preserveAspectRatio')).toBe('none')
    expect(wrapper.find('svg').attributes('viewBox')).toBe('0 0 100 100')
  })
})
