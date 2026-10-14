// @vitest-environment node
//
// startBootTrace prints one console line per boot (the thing people read) and now also hands
// the same numbers to whoever asked (the anonymous performance sample). The line must not
// change, a listener must never be able to break the boot, and one boot is reported once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { startBootTrace, onBootReport, __resetBootReports, type BootSummary } from '~/sync/bootTrace'

let info: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  // bootTrace times itself with performance.now(), which the fake clock drives; setSystemTime
  // only moves Date, so time is advanced explicitly.
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'requestAnimationFrame'] })
  __resetBootReports()
  info = vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(() => {
  info.mockRestore()
  vi.useRealTimers()
})

/** A boot with three marks, 100 ms / 2 s / 300 ms apart. */
function runBoot() {
  const trace = startBootTrace()
  vi.advanceTimersByTime(100)
  trace.mark('migrate')
  vi.advanceTimersByTime(2000)
  trace.mark('hydrate')
  trace.detail('3184 docs')
  vi.advanceTimersByTime(300)
  trace.mark('layout')
  return trace
}

describe('the console line', () => {
  it('is unchanged: total, then each step with its detail', () => {
    const trace = runBoot()
    trace.report()
    expect(info).toHaveBeenCalledTimes(1)
    expect(info.mock.calls[0]![0]).toBe('[nexow] boot 2.4s — migrate 100ms · hydrate 2.0s (3184 docs) · layout 300ms')
  })

  it('prints once however often report() is called', () => {
    const trace = runBoot()
    trace.report()
    trace.report()
    expect(info).toHaveBeenCalledTimes(1)
  })
})

describe('onBootReport', () => {
  it('delivers the boot as numbers once it is reported', () => {
    const seen: BootSummary[] = []
    onBootReport((s) => seen.push(s))
    runBoot().report()
    expect(seen).toHaveLength(1)
    expect(seen[0]!.totalMs).toBe(2400)
    expect(seen[0]!.steps).toEqual([
      { label: 'migrate', ms: 100 },
      { label: 'hydrate', ms: 2000, detail: '3184 docs' },
      { label: 'layout', ms: 300 }
    ])
    expect(seen[0]!.bytes).toBe(0)
  })

  it('tells a listener that subscribes AFTER the boot straight away', () => {
    runBoot().report()
    const seen: BootSummary[] = []
    onBootReport((s) => seen.push(s))
    expect(seen).toHaveLength(1)
  })

  it('stops delivering after unsubscribe', () => {
    const seen: BootSummary[] = []
    const off = onBootReport((s) => seen.push(s))
    off()
    runBoot().report()
    expect(seen).toHaveLength(0)
  })

  it('never lets a throwing listener break the boot or starve the others', () => {
    const seen: BootSummary[] = []
    onBootReport(() => { throw new Error('bad consumer') })
    onBootReport((s) => seen.push(s))
    expect(() => runBoot().report()).not.toThrow()
    expect(seen).toHaveLength(1)
    expect(info).toHaveBeenCalledTimes(1)
  })

  it('hands each listener its own copy: one that edits its summary cannot change what the next sees', () => {
    const second: BootSummary[] = []
    onBootReport((s) => { s.steps.length = 0; s.totalMs = -1 })
    onBootReport((s) => second.push(s))
    runBoot().report()
    expect(second[0]!.steps.map((x) => x.label)).toEqual(['migrate', 'hydrate', 'layout'])
    expect(second[0]!.totalMs).toBe(2400)

    // …nor what a LATER subscriber is replayed
    const late: BootSummary[] = []
    onBootReport((s) => late.push(s))
    expect(late[0]!.steps).toHaveLength(3)
    expect(late[0]!.totalMs).toBe(2400)
  })
})
