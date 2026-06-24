// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { SANDBOX_SRCDOC, frameKey, hash } from '~/utils/widgetSandbox'

describe('hash', () => {
  it('is deterministic for the same input', () => {
    expect(hash('export function render(){}')).toBe(hash('export function render(){}'))
  })

  it('differs for different input', () => {
    expect(hash('a')).not.toBe(hash('b'))
  })
})

describe('frameKey', () => {
  it('encodes the theme so light and dark differ for identical code', () => {
    expect(frameKey('CODE', true)).not.toBe(frameKey('CODE', false))
    expect(frameKey('CODE', true).startsWith('d:')).toBe(true)
    expect(frameKey('CODE', false).startsWith('l:')).toBe(true)
  })

  it('changes when the code changes', () => {
    expect(frameKey('one', true)).not.toBe(frameKey('two', true))
  })

  it('changes when the resolved theme colors change so recolors rebuild the iframe', () => {
    const a = { background: '#000', text: '#fff', grid: '#222', up: '#22c55e', down: '#ef4444', accent: '#3b82f6' }
    const b = { ...a, up: '#00ff00' }
    expect(frameKey('CODE', true, a)).not.toBe(frameKey('CODE', true, b))
    // Backward compatible: omitting theme colors keeps the old key shape.
    expect(frameKey('CODE', true).startsWith('d:')).toBe(true)
  })
})

describe('SANDBOX_SRCDOC', () => {
  it('is a self-contained HTML document with the host bridge handshake', () => {
    expect(SANDBOX_SRCDOC).toContain('<!doctype html>')
    expect(SANDBOX_SRCDOC).toContain("type:'ready'") // iframe announces itself
    expect(SANDBOX_SRCDOC).toContain("m.type === 'init'") // boots on init
    expect(SANDBOX_SRCDOC).toContain('sandbox') // references the sandbox concept in comments
  })

  it('closes its inline module script tag', () => {
    expect(SANDBOX_SRCDOC).toContain('</script></body></html>')
  })

  it('wires the persisted-state channel (setState + state:set + ctx.state)', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'state:set'") // setState forwards to host
    expect(SANDBOX_SRCDOC).toContain('function setState') // exposed on ctx
    expect(SANDBOX_SRCDOC).toContain('state: widgetState') // seeded into render ctx
  })
})
