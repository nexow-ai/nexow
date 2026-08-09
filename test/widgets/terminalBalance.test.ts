// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { isBalanced } from '~/widgets/terminal/balance'

describe('isBalanced', () => {
  it('accepts empty and simple input', () => {
    expect(isBalanced('')).toBe(true)
    expect(isBalanced('1 + 1')).toBe(true)
    expect(isBalanced('ctx.state')).toBe(true)
  })

  it('tracks every bracket kind', () => {
    expect(isBalanced('f(a, b)')).toBe(true)
    expect(isBalanced('[1, 2]')).toBe(true)
    expect(isBalanced('{ a: 1 }')).toBe(true)
    expect(isBalanced('f({ a: [1, 2] })')).toBe(true)
  })

  it('rejects an unclosed bracket', () => {
    expect(isBalanced('{a: 1')).toBe(false)
    expect(isBalanced('f(')).toBe(false)
    expect(isBalanced('[1,')).toBe(false)
  })

  it('rejects a mismatched pair and a stray closer', () => {
    expect(isBalanced('f(]')).toBe(false)
    expect(isBalanced(')')).toBe(false)
  })

  it('ignores brackets inside strings', () => {
    expect(isBalanced('"{"')).toBe(true)
    expect(isBalanced("'('")).toBe(true)
    expect(isBalanced('f("(")')).toBe(true)
  })

  it('rejects an unterminated string', () => {
    expect(isBalanced('"abc')).toBe(false)
    expect(isBalanced("'abc")).toBe(false)
    expect(isBalanced('`abc')).toBe(false)
  })

  it('honours escaped quotes', () => {
    expect(isBalanced('"a\\"b"')).toBe(true)
    expect(isBalanced('"a\\"')).toBe(false)
  })

  it('handles template interpolation, including nesting', () => {
    expect(isBalanced('`a${b}c`')).toBe(true)
    expect(isBalanced('`a${ `b${c}` }`')).toBe(true)
    expect(isBalanced('`a${b')).toBe(false)
    expect(isBalanced('`a${ {x: 1} }`')).toBe(true)
  })

  it('does not let a template brace close an object literal', () => {
    // `{` opened outside the template must still be open after `${…}` closes.
    expect(isBalanced('{ k: `${v}` ')).toBe(false)
  })

  it('ignores brackets inside comments', () => {
    expect(isBalanced('1 // {')).toBe(true)
    expect(isBalanced('1 /* ( */ + 1')).toBe(true)
    expect(isBalanced('f(a) // )')).toBe(true)
  })

  it('rejects an unterminated block comment', () => {
    expect(isBalanced('1 /* nope')).toBe(false)
  })

  it('treats a line comment as ending at the newline', () => {
    expect(isBalanced('// {\n1')).toBe(true)
    expect(isBalanced('// (\nf(')).toBe(false)
  })

  it('accepts a realistic pasted multi-line object', () => {
    expect(isBalanced('ctx.data.http({\n  url: "https://x/y",\n  method: "POST"\n})')).toBe(true)
  })
})
