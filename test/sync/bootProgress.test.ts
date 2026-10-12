// @vitest-environment happy-dom
//
// The boot splash's progress bar, reported by the boot itself. The bar used to be a
// timer pretending to be progress — it raced to 88% and then sat there for as long as
// the account's hydration took. What must hold now: every number the splash is given
// comes from work that happened, it never goes backwards, and the phase in progress
// gives the bar a ceiling it cannot creep past.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  bootStage,
  bootActivityAt,
  hangDelayMs,
  hydrateProgress,
  rememberHydrationSize,
  resetBootProgress,
  quietBootSplash,
  touchBootActivity,
  BOOT_HANG_MS,
  __resetBootProgress
} from '~/sync/bootProgress'

type Report = [value: number, ceiling: number | undefined, status: unknown]

const reports: Report[] = []
const quiet = vi.fn()

beforeEach(() => {
  reports.length = 0
  quiet.mockClear()
  __resetBootProgress()
  Object.assign(window, {
    nexowSplashProgress: (value: number, ceiling?: number, status?: unknown) => {
      reports.push([value, ceiling, status])
    },
    nexowSplashQuiet: quiet
  })
})

afterEach(() => {
  __resetBootProgress()
  vi.useRealTimers()
  Object.assign(window, { nexowSplashProgress: undefined, nexowSplashQuiet: undefined })
})

const values = () => reports.map((r) => r[0])
const last = () => reports.at(-1)!

describe('boot progress', () => {
  it('maps each phase onto its own span of the bar, ceiling included', () => {
    bootStage('auth', 1)
    bootStage('hydrate', 0.5)
    expect(last()[0]).toBeCloseTo(44, 5) // half of 26 → 62
    expect(last()[1]).toBe(62) // ...and it may creep no further than the phase end
  })

  it('never goes backwards', () => {
    bootStage('layout', 1)
    const high = last()[0]
    // A late report from an earlier phase (a retry, a re-entrant boot step) must not
    // rewind the bar — a bar that gives ground reads as the app failing.
    bootStage('auth', 0)
    expect(last()[0]).toBe(high)
    expect(values().every((v, i, all) => i === 0 || v >= all[i - 1]!)).toBe(true)
  })

  it('clamps a fraction to its phase', () => {
    bootStage('widgets', 4)
    expect(last()[0]).toBe(98)
    resetBootProgress()
    bootStage('widgets', -1)
    expect(last()[0]).toBe(72)
  })

  it('passes a real step through for the splash to print', () => {
    bootStage('widgets', 0.25, { key: 'widgets', done: 3, total: 12 })
    expect(last()[2]).toEqual({ key: 'widgets', done: 3, total: 12 })
  })

  it('measures hydration against what the last boot actually cost', () => {
    rememberHydrationSize(4_000)
    hydrateProgress(2_000)
    // Half the account's docs are in: half of the hydrate span (26 → 62).
    expect(last()[0]).toBeCloseTo(44, 5)
  })

  it('keeps moving when there is no estimate to measure against', () => {
    // A first boot cannot know its total — keyset pagination discovers the end by
    // reaching it. The fallback must always advance and never arrive.
    const seen: number[] = []
    for (const rows of [500, 1_000, 2_000, 8_000, 40_000]) {
      hydrateProgress(rows)
      seen.push(last()[0])
    }
    expect(seen.every((v, i) => i === 0 || v > seen[i - 1]!)).toBe(true)
    expect(seen.at(-1)!).toBeLessThan(62)
  })

  it('never reports a phase as complete while it is still fetching', () => {
    rememberHydrationSize(100) // the account grew a lot since the last boot
    hydrateProgress(10_000)
    expect(last()[0]).toBeLessThan(62)
  })

  it('starts over for the next boot', () => {
    bootStage('widgets', 1)
    resetBootProgress()
    bootStage('auth', 0)
    expect(last()[0]).toBe(8)
  })

  it('asks the splash to stop animating when the widgets take the main thread', () => {
    quietBootSplash()
    expect(quiet).toHaveBeenCalled()
  })

  it('treats a hidden tab and the PIN glass as not-a-hang, and silence as one', () => {
    const now = 1_000_000
    const base = {
      now,
      since: now - 5_000,
      hidden: false,
      appLockHolding: false,
      lockResumedAt: 0
    }
    // Still working: wait out the rest of the window.
    expect(hangDelayMs(base)).toBe(BOOT_HANG_MS - 5_000)
    // Nothing has happened for the whole window.
    expect(hangDelayMs({ ...base, since: now - BOOT_HANG_MS })).toBe(0)
    // Backgrounded phone: the OS froze the boot, it did not fail.
    expect(hangDelayMs({ ...base, hidden: true, since: now - BOOT_HANG_MS - 1 })).toBe(BOOT_HANG_MS)
    expect(hangDelayMs({ ...base, appLockHolding: true, since: now - BOOT_HANG_MS - 1 })).toBe(BOOT_HANG_MS)
    // The glass just came down — hydration gets a fresh window even though the
    // last progress report is older than that.
    expect(hangDelayMs({ ...base, since: now - BOOT_HANG_MS, lockResumedAt: now - 4_000 })).toBe(BOOT_HANG_MS - 4_000)
  })

  it('a progress report is a sign of life', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-13T00:00:00Z'))
    touchBootActivity()
    const started = bootActivityAt()
    vi.setSystemTime(new Date('2026-10-13T00:00:20Z'))
    bootStage('hydrate', 0.2)
    expect(bootActivityAt()).toBeGreaterThan(started)
    expect(hangDelayMs({
      now: Date.now(),
      since: bootActivityAt(),
      hidden: false,
      appLockHolding: false,
      lockResumedAt: 0
    })).toBe(BOOT_HANG_MS)
  })

  it('is inert when no splash is listening', () => {
    Object.assign(window, { nexowSplashProgress: undefined, nexowSplashQuiet: undefined })
    expect(() => {
      bootStage('hydrate', 0.5)
      hydrateProgress(10)
      quietBootSplash()
    }).not.toThrow()
  })
})
