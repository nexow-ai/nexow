// @vitest-environment node
// The rules the tips plugin applies before surfacing a tip. Pure, so they can be
// pinned without driving the plugin's 1–5 minute timer loop.

import { describe, it, expect } from 'vitest'
import {
  TIP_FIRST_INTERVAL_MS,
  TIP_INTERVAL_MIN_MS,
  TIP_INTERVAL_MAX_MS,
  canShowTip,
  nextTipIntervalMs
} from '~/tips/catalog'

const OK = { tipsEnabled: true, bootReady: true, visible: true, onboardingActive: false }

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

  it('is blocked by ANY single failing condition', () => {
    for (const key of ['tipsEnabled', 'bootReady', 'visible'] as const) {
      expect(canShowTip({ ...OK, [key]: false }), key).toBe(false)
    }
  })
})

describe('tip scheduling', () => {
  it('arms the first tip a minute after the workspace is ready', () => {
    expect(TIP_FIRST_INTERVAL_MS).toBe(60_000)
  })

  it('keeps subsequent gaps inside the advertised window', () => {
    for (let i = 0; i < 200; i++) {
      const gap = nextTipIntervalMs()
      expect(gap).toBeGreaterThanOrEqual(TIP_INTERVAL_MIN_MS)
      expect(gap).toBeLessThanOrEqual(TIP_INTERVAL_MAX_MS)
    }
  })
})
