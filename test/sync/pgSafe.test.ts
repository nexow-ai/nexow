// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { pgSafe, pgSafeText } from '~/sync/pgSafe'

describe('pgSafe', () => {
  it('replaces NUL and lone surrogates with U+FFFD, keeps real pairs', () => {
    expect(pgSafe('a\u0000b')).toBe('a�b')
    expect(pgSafe('cut \ud83d')).toBe('cut �')
    expect(pgSafe('\ude00 orphan low')).toBe('� orphan low')
    expect(pgSafe('pair 😀 ok')).toBe('pair 😀 ok')
    expect(pgSafe('\ud83d\ud83d😀')).toBe('��😀')
  })

  it('repairs nested values and keys without mutating the input', () => {
    const input = { list: ['ok', 'x\u0000'], nested: { ['k\ud800']: 1, fine: 'yes' }, n: 3, b: true, z: null }
    const out = pgSafe(input)
    expect(out).toEqual({ list: ['ok', 'x�'], nested: { 'k�': 1, fine: 'yes' }, n: 3, b: true, z: null })
    expect(input.list[1]).toBe('x\u0000')
    expect(Object.keys(input.nested)).toContain('k\ud800')
  })

  it('returns the same reference when nothing needs repair', () => {
    const clean = { a: 'text', b: [1, 'two', { c: '😀' }] }
    expect(pgSafe(clean)).toBe(clean)
    expect(pgSafe(clean.b)).toBe(clean.b)
  })
})

describe('pgSafeText', () => {
  it('repairs one string, and hands back the same string when nothing needed it', () => {
    expect(pgSafeText('bytes \u0000 and half \ud83d')).toBe('bytes \ufffd and half \ufffd')
    const clean = 'fine 😀'
    expect(pgSafeText(clean)).toBe(clean)
  })
})
