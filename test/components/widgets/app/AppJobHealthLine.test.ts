// The health line over botHealth(): the states a user must be able to tell apart get
// their own words (from widget.app.health.*), and only the auto-paused one gets a button.
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AppJobHealthLine from '~/components/widgets/app/AppJobHealthLine.vue'
import type { HealthInput } from '~/widgets/apps/health'

const EN = JSON.parse(readFileSync(join(process.cwd(), 'i18n/locales/en/widget.json'), 'utf8')).widget.app.health as Record<string, string>

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString()

async function mount(job: HealthInput, props: Record<string, unknown> = {}) {
  return mountSuspended(AppJobHealthLine, { props: { job, ...props } })
}

describe('WidgetsAppJobHealthLine', () => {
  it('a healthy job renders one quiet "next run in …" line', async () => {
    const w = await mount({ enabled: true, next_run_at: inMinutes(4), last_run_at: inMinutes(-11), consecutive_failures: 0 })
    const line = w.find('.app-health')
    expect(line.attributes('data-state')).toBe('ok')
    expect(line.text()).toContain(EN.nextRun!.split('{next}')[0]!.trim())
    expect(w.findAll('button')).toHaveLength(0)
  })

  it('a job the owner paused renders nothing (the deployment controls already say so)', async () => {
    const w = await mount({ enabled: false, pause_reason: null })
    expect(w.find('.app-health').exists()).toBe(false)
  })

  it('a job the executor paused says so, with a Resume that bubbles up', async () => {
    const w = await mount({ enabled: false, pause_reason: 'failing', consecutive_failures: 10, last_error: 'boom' })
    const line = w.find('.app-health')
    expect(line.attributes('data-state')).toBe('autoPaused')
    expect(line.text()).toContain(EN.autoPaused!.replace('{n}', '10'))
    expect(line.text()).toContain('boom')
    await w.find('button').trigger('click')
    expect(w.emitted('resume')).toHaveLength(1)
  })

  it('a retrying job says how many failures and how many tries are left', async () => {
    const w = await mount({ enabled: true, next_run_at: inMinutes(30), last_run_at: inMinutes(-15), consecutive_failures: 3, last_error: 'HTTP 502' })
    const line = w.find('.app-health')
    expect(line.attributes('data-state')).toBe('retrying')
    expect(line.text()).toContain('3')
    expect(line.text()).toContain(EN.pausesIn!.replace('{n}', '7').replace('{max}', '10'))
  })

  it('attentionOnly hides the healthy line but not an alarming one', async () => {
    const ok = await mount({ enabled: true, next_run_at: inMinutes(4), last_run_at: inMinutes(-11) }, { attentionOnly: true })
    expect(ok.find('.app-health').exists()).toBe(false)
    const stalled = await mount({ enabled: true, next_run_at: inMinutes(-20), last_run_at: inMinutes(-40) }, { attentionOnly: true })
    expect(stalled.find('.app-health').attributes('data-state')).toBe('stalled')
  })
})
