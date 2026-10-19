// @vitest-environment node
//
// Canonical JSON for anything that gets content-hashed (bot.json, app.json). The
// property that matters is the one jsonb breaks: the TEXT must be a function of
// the value alone, never of the key order it happened to arrive with — otherwise
// two devices hash the same document differently and the version rail calls one
// of them tampered. The remaining cases pin the formatting a reader relies on.

import { describe, it, expect } from 'vitest'
import { stableStringify } from '~/widgets/apps/stableJson'

describe('stableStringify', () => {
  it('sorts keys so key order in the value never reaches the text', () => {
    const a = { title: 't', schedule: '1h', delivery: ['notify'], spec: { processor: 'rsi', params: { level: 30 } } }
    const b = { spec: { params: { level: 30 }, processor: 'rsi' }, delivery: ['notify'], schedule: '1h', title: 't' }
    expect(stableStringify(b)).toBe(stableStringify(a))
    expect(stableStringify(a)).toBe(stableStringify(a))
  })

  it('sorts nested keys too, not just the top level', () => {
    const a = { source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' } }
    const b = { source: { interval: '1h', symbol: 'BTCUSDT', provider: 'binance' } }
    expect(stableStringify(a)).toBe(stableStringify(b))
    expect(stableStringify(a)).toBe('{\n  "source": {\n    "interval": "1h",\n    "provider": "binance",\n    "symbol": "BTCUSDT"\n  }\n}')
  })

  it('drops undefined properties rather than writing them', () => {
    expect(stableStringify({ b: undefined, a: 1 })).toBe('{\n  "a": 1\n}')
    expect(stableStringify({ only: undefined })).toBe('{}')
  })

  it('preserves array order and element values', () => {
    expect(stableStringify({ delivery: ['webhook', 'notify', 'bus'] })).toBe(
      '{\n  "delivery": [\n    "webhook",\n    "notify",\n    "bus"\n  ]\n}'
    )
    expect(stableStringify([])).toBe('[]')
    expect(stableStringify([[1, 2], { z: 1, a: 2 }])).toBe('[\n  [\n    1,\n    2\n  ],\n  {\n    "a": 2,\n    "z": 1\n  }\n]')
  })

  it('indents nested levels by the given width', () => {
    const value = { outer: { inner: [1] } }
    expect(stableStringify(value, 4)).toBe('{\n    "outer": {\n        "inner": [\n            1\n        ]\n    }\n}')
    expect(stableStringify(value, 0)).toBe('{\n"outer": {\n"inner": [\n1\n]\n}\n}')
  })

  it('writes scalars and null exactly like JSON.stringify', () => {
    expect(stableStringify(null)).toBe('null')
    expect(stableStringify('a"b')).toBe('"a\\"b"')
    expect(stableStringify(1.5)).toBe('1.5')
    expect(stableStringify(true)).toBe('true')
    expect(stableStringify(undefined)).toBe('null')
  })

  it('is stable under repeated round-trips', () => {
    const text = stableStringify({ b: { d: 1, c: [3, { f: 1, e: 2 }] }, a: 'x' })
    expect(stableStringify(JSON.parse(text))).toBe(text)
  })
})
