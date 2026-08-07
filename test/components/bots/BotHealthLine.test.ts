// The health line on a bot card. What matters here is that the four states a user
// must be able to tell apart actually read differently — a bot the executor gave up
// on must never look like one the user paused, and a bot that is backing off must
// not claim it will run at its normal cadence.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotHealthLine from '~/components/bots/BotHealthLine.vue'
import type { HealthInput } from '~/bots/health'

const MINUTE = 60_000
const iso = (deltaMs: number) => new Date(Date.now() + deltaMs).toISOString()

const bot = (over: Partial<HealthInput> = {}): HealthInput => ({
  enabled: true,
  last_run_at: iso(-MINUTE),
  next_run_at: iso(4 * MINUTE),
  ...over
})

describe('BotHealthLine', () => {
  it('shows a quiet countdown for a healthy bot', async () => {
    const wrapper = await mountSuspended(BotHealthLine, { props: { bot: bot({ last_status: 'ok' }) } })
    expect(wrapper.text()).toContain('Next run in')
    // Nothing to act on: no Resume, no alarm.
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('says nothing at all about a bot the user paused', async () => {
    // The switch already says "off". A second, louder statement of the same fact
    // would train the user to ignore the line that matters.
    const wrapper = await mountSuspended(BotHealthLine, {
      props: { bot: bot({ enabled: false, pause_reason: 'user' }) }
    })
    expect(wrapper.text().trim()).toBe('')
  })

  it('offers Resume for a bot the executor auto-paused, and names the reason', async () => {
    const wrapper = await mountSuspended(BotHealthLine, {
      props: {
        bot: bot({
          enabled: false,
          pause_reason: 'failing',
          consecutive_failures: 10,
          last_error: 'symbol delisted'
        })
      }
    })
    expect(wrapper.text()).toContain('Paused automatically after 10 failed runs')
    expect(wrapper.text()).toContain('symbol delisted')

    const resume = wrapper.findAll('button').find((b) => b.text().includes('Resume'))
    expect(resume).toBeTruthy()
    await resume!.trigger('click')
    expect(wrapper.emitted('resume')).toHaveLength(1)
  })

  it('reports the backoff and how many tries are left while retrying', async () => {
    const wrapper = await mountSuspended(BotHealthLine, {
      props: {
        bot: bot({
          last_status: 'error',
          consecutive_failures: 3,
          last_error: 'venue timed out',
          next_run_at: iso(60 * MINUTE)
        })
      }
    })
    // The honest number is the backed-off one, not the configured cadence.
    expect(wrapper.text()).toContain('3 failed runs')
    expect(wrapper.text()).toContain('1h 0m')
    expect(wrapper.text()).toContain('7 more')
    expect(wrapper.text()).toContain('venue timed out')
  })

  it('admits when the scheduler is behind instead of promising a run', async () => {
    const wrapper = await mountSuspended(BotHealthLine, {
      props: { bot: bot({ next_run_at: iso(-30 * MINUTE) }) }
    })
    expect(wrapper.text()).toContain('Overdue')
  })

  it('attentionOnly hides the healthy line but keeps the alarming one', async () => {
    const quiet = await mountSuspended(BotHealthLine, {
      props: { bot: bot({ last_status: 'ok' }), attentionOnly: true }
    })
    expect(quiet.text().trim()).toBe('')

    const loud = await mountSuspended(BotHealthLine, {
      props: { bot: bot({ enabled: false, pause_reason: 'failing', consecutive_failures: 10 }), attentionOnly: true }
    })
    expect(loud.text()).toContain('Paused automatically')
  })
})
