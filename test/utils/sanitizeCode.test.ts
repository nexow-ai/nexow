// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { sanitizeCode } from '~/composables/codegen/useWidgetAI'

describe('sanitizeCode', () => {
  it('strips a ```js fenced block down to its body', () => {
    const raw = '```js\nconst x = 1\n```'
    expect(sanitizeCode(raw)).toBe('const x = 1')
  })

  it('strips a bare ``` fence (no language tag)', () => {
    const raw = '```\nhello()\n```'
    expect(sanitizeCode(raw)).toBe('hello()')
  })

  it('trims surrounding whitespace', () => {
    expect(sanitizeCode('  \n  const y = 2  \n  ')).toBe('const y = 2')
  })

  it('leaves un-fenced code untouched', () => {
    expect(sanitizeCode('return 42')).toBe('return 42')
  })

  it('extracts a fenced module from surrounding prose', () => {
    const raw = [
      "I don't have direct access to your account here, but this module handles it.",
      '```js',
      'export async function render(ctx) {',
      "  ctx.mount.textContent = 'OANDA Instruments'",
      '}',
      '```'
    ].join('\n')

    expect(sanitizeCode(raw)).toBe([
      'export async function render(ctx) {',
      "  ctx.mount.textContent = 'OANDA Instruments'",
      '}'
    ].join('\n'))
  })

  it('extracts a fenced module from reference prose', () => {
    const raw = [
      "The reference confirms there's no generic instrument-list surface exposed through `ctx.data`.",
      '',
      '```javascript',
      'export async function render(ctx) {',
      "  ctx.mount.textContent = 'OANDA Instruments'",
      '}',
      '```'
    ].join('\n')

    expect(sanitizeCode(raw)).toBe([
      'export async function render(ctx) {',
      "  ctx.mount.textContent = 'OANDA Instruments'",
      '}'
    ].join('\n'))
  })

  it('prefers the fenced block that exports render', () => {
    const raw = [
      'Notes:',
      '```text',
      'OANDA Instrument list',
      '```',
      '```javascript',
      'export function render(ctx) { ctx.mount.textContent = "ok" }',
      '```'
    ].join('\n')

    expect(sanitizeCode(raw)).toBe('export function render(ctx) { ctx.mount.textContent = "ok" }')
  })

  it('strips obvious prose before an unfenced module', () => {
    const raw = [
      "I don't need anything else to build this.",
      'export async function render(ctx) {',
      '  ctx.mount.textContent = "ready"',
      '}'
    ].join('\n')

    expect(sanitizeCode(raw)).toBe([
      'export async function render(ctx) {',
      '  ctx.mount.textContent = "ready"',
      '}'
    ].join('\n'))
  })

  it('only unwraps a full-string fence, not inline backticks', () => {
    const raw = 'const s = `not a fence`'
    expect(sanitizeCode(raw)).toBe('const s = `not a fence`')
  })
})
