// The Security tab's summary card: one ring, one sentence, one row of marks.
//
// Its whole reason to exist is that the number has to be honest. Two rules from
// securityPosture.ts show up here as rendering: paid guards live BEHIND a divider
// and can only ever add (a free account must be able to reach the good words), and
// a check that cannot apply yet is drawn faded rather than failed. The sentence
// underneath must name the single highest-weight thing still missing — and switch
// to "you're done" rather than inventing a next step.
//
// The marks are also the page's table of contents: each one emits `focus` with the
// control it stands for, which is what scrolls the tab.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { computed, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import SecurityPostureCard from '~/components/account/SecurityPostureCard.vue'
import { assessPosture, type PostureInput } from '~/utils/security/securityPosture'

const NOTHING_ON: PostureInput = {
  mfaEnrolled: false,
  recoveryCodes: 0,
  appLockEnabled: false,
  privateStorage: false,
  alertsEnabled: false,
  locationGuardArmed: false,
  vaultStepUp: false
}

const input = ref<PostureInput>({ ...NOTHING_ON })

mockNuxtImport('useSecurityCenter', () => () => ({
  posture: computed(() => assessPosture(input.value)),
  // Only `posture` is read by the card; the rest is what the security-alerts
  // plugin calls on the (signed-out) boot this environment performs.
  onEvent: vi.fn(() => () => {}),
  startLive: vi.fn(),
  stopLive: vi.fn(),
  load: vi.fn(async () => {}),
  reset: vi.fn()
}))

const mount = (over: Partial<PostureInput> = {}) => {
  input.value = { ...NOTHING_ON, ...over }
  return mountSuspended(SecurityPostureCard)
}

const marks = (w: VueWrapper) => w.findAll('button.mark')
const markFor = (w: VueWrapper, label: string) => w.find(`button.mark[aria-label="${label}"]`)

beforeEach(() => {
  input.value = { ...NOTHING_ON }
})

describe('AccountSecurityPostureCard — the number', () => {
  it('reads Exposed at zero and empties the ring', async () => {
    const w = await mount()
    expect(w.text()).toContain('0')
    expect(w.text()).toContain('Exposed')
    expect(w.find('circle.ring').attributes('stroke-dasharray')).toMatch(/^0 /)
    // The band's hue drives the whole card, not just the label.
    expect(w.find('section.posture').attributes('style')).toContain('#f87171')
  })

  it('fills the ring in proportion to the score and colours the band', async () => {
    const w = await mount({ mfaEnrolled: true, recoveryCodes: 5, appLockEnabled: true, privateStorage: true })
    expect(w.text()).toContain('100')
    expect(w.text()).toContain('Solid')

    const dash = w.find('circle.ring').attributes('stroke-dasharray')!
    const [drawn, total] = dash.split(' ').map(Number)
    expect(drawn).toBeCloseTo(total!, 5)
    expect(w.find('section.posture').attributes('style')).toContain('#35e6b0')
  })

  it('never docks a free account for the paid guards — and only awards the top word with one', async () => {
    const everythingFree = { mfaEnrolled: true, recoveryCodes: 5, appLockEnabled: true, privateStorage: true }
    const free = await mount(everythingFree)
    expect(free.text()).toContain('Solid')
    expect(free.text()).not.toContain('Hardened')

    const paid = await mount({ ...everythingFree, alertsEnabled: true })
    expect(paid.text()).toContain('Hardened')
    expect(paid.find('section.posture').attributes('style')).toContain('#22d3ee')
  })
})

describe('AccountSecurityPostureCard — the next step', () => {
  it('names the highest-weight unmet control', async () => {
    const w = await mount()
    expect(w.text()).toContain('Best next step: Two-factor authentication.')
  })

  it('moves on once the heaviest one is done', async () => {
    const w = await mount({ mfaEnrolled: true, recoveryCodes: 5 })
    expect(w.text()).toContain('Best next step: App Lock PIN.')
  })

  it('never counts a paid guard as the next step', async () => {
    // Everything free is on; the only things left are the premium marks.
    const w = await mount({ mfaEnrolled: true, recoveryCodes: 5, appLockEnabled: true, privateStorage: true })
    expect(w.text()).toContain('Every control available to you is on.')
    expect(w.text()).not.toContain('Best next step')
  })
})

describe('AccountSecurityPostureCard — the marks', () => {
  it('draws the four core controls, a divider, then the three paid ones', async () => {
    const w = await mount()
    expect(marks(w)).toHaveLength(7)
    expect(w.findAll('button.mark--premium')).toHaveLength(3)
    expect(w.find('span[aria-hidden="true"].w-px').exists()).toBe(true)

    const labels = marks(w).map((m) => m.attributes('aria-label'))
    expect(labels).toEqual([
      'Two-factor authentication',
      'Recovery codes',
      'App Lock PIN',
      'Device-only storage',
      'Security alerts',
      'Location guard',
      'Vault step-up'
    ])
  })

  it('lights only the controls that are actually on', async () => {
    const w = await mount({ appLockEnabled: true, locationGuardArmed: true })
    expect(markFor(w, 'App Lock PIN').classes()).toContain('mark--on')
    expect(markFor(w, 'Location guard').classes()).toContain('mark--on')
    expect(markFor(w, 'Two-factor authentication').classes()).not.toContain('mark--on')
    expect(markFor(w, 'Security alerts').classes()).not.toContain('mark--on')
  })

  it('fades recovery codes rather than failing them while there is no factor', async () => {
    const noFactor = await mount()
    expect(markFor(noFactor, 'Recovery codes').classes()).toContain('mark--na')

    const withFactor = await mount({ mfaEnrolled: true })
    expect(markFor(withFactor, 'Recovery codes').classes()).not.toContain('mark--na')
    expect(markFor(withFactor, 'Recovery codes').classes()).not.toContain('mark--on')
  })

  it('is a map of the page: each mark asks for its own control', async () => {
    const w = await mount()
    await markFor(w, 'App Lock PIN').trigger('click')
    await markFor(w, 'Vault step-up').trigger('click')
    expect(w.emitted('focus')).toEqual([['appLock'], ['vaultStepUp']])
  })

  it('carries the glyph the scoring module assigned each control', async () => {
    const w = await mount()
    expect(markFor(w, 'Two-factor authentication').find('[name="i-lucide-smartphone"]').exists()).toBe(true)
    expect(markFor(w, 'Location guard').find('[name="i-lucide-globe-lock"]').exists()).toBe(true)
  })
})
