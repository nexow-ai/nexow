// @vitest-environment node
//
// server/utils/rumSample.ts is the allow-list between a browser and the perf_samples table.
// The properties that matter are negative ones: nothing identifying can be smuggled in, values
// cannot be wild enough to skew the percentiles, and an unknown enum value is a rejection, not
// a stored guess.

import { describe, it, expect } from 'vitest'
import { parseRumSample, rumRow, RUM_VERSION } from '~~/server/utils/rumSample'

const good = {
  v: RUM_VERSION,
  build: '0.35.1-dev.11',
  device: 'desktop',
  cores: '9+',
  mem: '8+',
  net: '4g',
  boot: 'snapshot',
  bootMs: 4321.6,
  steps: { migrate: 12, hydrate: 1800.4, layout: 150, mount: 900, widgets: 1300, posters: 40 },
  lcp: 2100,
  cls: 0.0456,
  inp: 180,
  longTasks: 7,
  longTaskMs: 640
}

const parse = (over: Record<string, unknown> = {}) => parseRumSample({ ...good, ...over })

describe('parseRumSample — accepting', () => {
  it('accepts a complete sample and rounds timings to whole milliseconds', () => {
    const r = parse()
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.bootMs).toBe(4322)
    expect(r.value.steps.hydrate).toBe(1800)
    expect(r.value.cls).toBe(0.046)
    expect(r.value.device).toBe('desktop')
  })

  it('accepts a sample with only some measurements (a short session has no INP yet)', () => {
    const r = parse({ inp: null, lcp: null, cls: null, steps: { hydrate: 100 } })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.steps).toEqual({ hydrate: 100 })
  })

  it('treats missing long-task counters as zero', () => {
    const { longTasks: _a, longTaskMs: _b, ...rest } = good
    const r = parseRumSample(rest)
    expect(r.ok && r.value.longTasks === 0 && r.value.longTaskMs === 0).toBe(true)
  })
})

describe('parseRumSample — rejecting', () => {
  it.each([
    ['not an object', 'hello'],
    ['null', null],
    ['an array', [good]],
    ['a wrong version', { ...good, v: 2 }],
    ['no version', { ...good, v: undefined }]
  ])('rejects %s', (_n, body) => {
    expect(parseRumSample(body).ok).toBe(false)
  })

  it.each([
    ['a build with a path in it', { build: '../../etc/passwd' }],
    ['an empty build', { build: '' }],
    ['a build that is too long', { build: 'x'.repeat(41) }],
    ['an unknown device class', { device: 'smart-fridge' }],
    ['a raw core count instead of a bucket', { cores: '12' }],
    ['a raw memory figure instead of a bucket', { mem: '16384' }],
    ['an unknown network type', { net: '5g-ultra' }],
    ['an unknown boot kind', { boot: 'hot' }]
  ])('rejects %s', (_n, over) => {
    expect(parse(over).ok).toBe(false)
  })

  it.each([
    ['a negative boot time', { bootMs: -1 }],
    ['a boot time beyond ten minutes', { bootMs: 600_001 }],
    ['NaN', { lcp: Number.NaN }],
    ['Infinity', { inp: Number.POSITIVE_INFINITY }],
    ['a string for a timing', { bootMs: '4000' }],
    ['a layout shift beyond the cap', { cls: 101 }],
    ['an absurd long-task count', { longTasks: 1e9 }],
    ['an out-of-range step', { steps: { hydrate: 9e9 } }],
    ['steps that are not an object', { steps: [1, 2] }]
  ])('rejects %s', (_n, over) => {
    expect(parse(over).ok).toBe(false)
  })

  it('rejects a sample that measured nothing, instead of storing a row of buckets', () => {
    expect(parse({ bootMs: null, lcp: null, inp: null, cls: null, steps: {} }).ok).toBe(false)
  })
})

describe('what can reach the table', () => {
  const SMUGGLED = {
    ip: '203.0.113.9',
    userId: 'user-1',
    user_id: 'user-1',
    email: 'a@b.c',
    url: 'https://x.nexow.ai/?token=secret',
    path: '/workspace/finance',
    userAgent: 'Mozilla/5.0 …',
    referrer: 'https://example.com',
    fingerprint: 'abc123',
    widgetTitles: ['My secret strategy']
  }

  it('drops every unknown field — only the allow-listed columns come out', () => {
    const r = parseRumSample({ ...good, ...SMUGGLED, steps: { ...good.steps, evil: 5, 'ip': 1 } })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const row = rumRow(r.value)
    expect(Object.keys(row).sort()).toEqual(
      [
        'boot', 'boot_ms', 'build', 'cls', 'cores', 'device', 'hydrate_ms', 'inp_ms', 'layout_ms', 'lcp_ms',
        'long_task_ms', 'long_tasks', 'mem', 'migrate_ms', 'mount_ms', 'net', 'posters_ms', 'widgets_ms'
      ].sort()
    )
    expect(JSON.stringify(row)).not.toMatch(/203\.0\.113|user-1|a@b\.c|secret|Mozilla|example\.com|abc123|\/workspace/)
  })

  it('maps steps to their columns and leaves unmeasured ones null', () => {
    const r = parse({ steps: { hydrate: 100, mount: 200 } })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const row = rumRow(r.value)
    expect(row).toMatchObject({ hydrate_ms: 100, mount_ms: 200, migrate_ms: null, layout_ms: null, widgets_ms: null, posters_ms: null })
  })
})
