// @vitest-environment node
// The rules the tips plugin applies before surfacing a tip. Pure, so they can be
// pinned without driving the plugin's escalating timer loop.

import { describe, it, expect } from 'vitest'
import {
  TIP_MINUTE_MS,
  canShowTip,
  tipIntervalMs
} from '~/tips/catalog'

const OK = { tipsEnabled: true, bootReady: true, visible: true, onboardingActive: false, demoActive: false }

describe('canShowTip', () => {
  it('shows a tip when the workspace is ready and nothing else owns the screen', () => {
    expect(canShowTip(OK)).toBe(true)
  })

  it('respects the user preference', () => {
    expect(canShowTip({ ...OK, tipsEnabled: false })).toBe(false)
  })

  it('never fires on the splash or the auth wall', () => {
    expect(canShowTip({ ...OK, bootReady: false })).toBe(false)
  })

  it('does not spend a tip on a hidden tab', () => {
    expect(canShowTip({ ...OK, visible: false })).toBe(false)
  })

  it('never talks over the onboarding robot', () => {
    // The load-bearing one: the first tip is armed 1 minute after boot, but a new
    // account's interview + tour is ~50s of TYPING before any human reading or
    // clicking — so without this, effectively every new user gets tips landing on
    // NEXO mid-sentence.
    expect(canShowTip({ ...OK, onboardingActive: true })).toBe(false)
  })

  it('never lands on a tip the user is trying out', () => {
    // Try plays a robot walk-through under a full-screen blocker; a fresh tip
    // toast arriving mid-demo would be unclickable and would talk over it.
    expect(canShowTip({ ...OK, demoActive: true })).toBe(false)
  })

  it('is blocked by ANY single failing condition', () => {
    for (const key of ['tipsEnabled', 'bootReady', 'visible'] as const) {
      expect(canShowTip({ ...OK, [key]: false }), key).toBe(false)
    }
  })
})

describe('tip scheduling', () => {
  it('waits n minutes before tip n (1, then +2, then +3, …)', () => {
    expect(tipIntervalMs(1)).toBe(1 * TIP_MINUTE_MS)
    expect(tipIntervalMs(2)).toBe(2 * TIP_MINUTE_MS)
    expect(tipIntervalMs(3)).toBe(3 * TIP_MINUTE_MS)
    expect(tipIntervalMs(5)).toBe(5 * TIP_MINUTE_MS)
  })

  it('clamps non-positive ordinals to one minute', () => {
    expect(tipIntervalMs(0)).toBe(TIP_MINUTE_MS)
    expect(tipIntervalMs(-3)).toBe(TIP_MINUTE_MS)
  })
})
