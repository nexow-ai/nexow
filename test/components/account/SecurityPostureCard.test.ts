// The Security tab's summary card: one ring, one sentence, one next-step button and
// a labelled checklist of every control with its state.
//
// Its whole reason to exist is that the number has to be honest. Two rules from
// securityPosture.ts show up here as rendering: paid guards live BEHIND a divider
// and can only ever add (a free account must be able to reach the good words), and
// a check that cannot apply yet is drawn faded rather than failed. The sentence
// underneath must name the single highest-weight thing still missing — and switch
// to "you're done" rather than inventing a next step.
//
// The checklist rows are also the page's table of contents: each one emits `focus`
// with the control it stands for, which is what scrolls the tab.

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

const rows = (w: VueWrapper) => w.findAll('button.check-row')
const rowFor = (w: VueWrapper, label: string) => rows(w).find((r) => r.text().includes(label))!
const stateOf = (w: VueWrapper, label: string) => rowFor(w, label).find('.check-row__state').text()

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

describe('AccountSecurityPostureCard — the next-step button', () => {
  it('is a real button that asks for the control the sentence names', async () => {
    const w = await mount()
    const cta = w.find('button.next-step')
    expect(cta.text()).toBe('Set it up')
    await cta.trigger('click')
    expect(w.emitted('focus')).toEqual([['mfa']])
  })

  it('disappears once there is nothing left to do', async () => {
    const w = await mount({ mfaEnrolled: true, recoveryCodes: 5, appLockEnabled: true, privateStorage: true })
    expect(w.find('button.next-step').exists()).toBe(false)
  })
})

describe('AccountSecurityPostureCard — the checklist', () => {
  it('lists the four core controls by name, then the three paid ones under their own heading', async () => {
    const w = await mount()
    expect(rows(w)).toHaveLength(7)
    expect(w.findAll('button.check-row--premium')).toHaveLength(3)
    expect(w.find('.extras-heading').text()).toContain('Extra hardening')

    const labels = rows(w).map((r) => r.find('.truncate').text())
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

  it('labels each control with its state in words, not just a colour', async () => {
    const w = await mount({ appLockEnabled: true, locationGuardArmed: true })
    expect(stateOf(w, 'App Lock PIN')).toBe('On')
    expect(rowFor(w, 'App Lock PIN').classes()).toContain('check-row--on')
    expect(stateOf(w, 'Location guard')).toBe('On')
    expect(stateOf(w, 'Two-factor authentication')).toBe('Off')
    expect(rowFor(w, 'Two-factor authentication').classes()).toContain('check-row--off')
    expect(stateOf(w, 'Security alerts')).toBe('Off')
  })

  it('marks recovery codes as waiting on two-factor rather than failing them', async () => {
    const noFactor = await mount()
    expect(rowFor(noFactor, 'Recovery codes').classes()).toContain('check-row--na')
    expect(stateOf(noFactor, 'Recovery codes')).toBe('Needs 2FA first')

    const withFactor = await mount({ mfaEnrolled: true })
    expect(rowFor(withFactor, 'Recovery codes').classes()).toContain('check-row--off')
  })

  it('is a map of the page: each row asks for its own control', async () => {
    const w = await mount()
    await rowFor(w, 'App Lock PIN').trigger('click')
    await rowFor(w, 'Vault step-up').trigger('click')
    expect(w.emitted('focus')).toEqual([['appLock'], ['vaultStepUp']])
  })

  it('carries the glyph the scoring module assigned each control', async () => {
    const w = await mount()
    expect(rowFor(w, 'Two-factor authentication').find('[name="i-lucide-smartphone"]').exists()).toBe(true)
    expect(rowFor(w, 'Location guard').find('[name="i-lucide-globe-lock"]').exists()).toBe(true)
  })
})
