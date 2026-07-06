// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { SANDBOX_SRCDOC, frameKey, hash } from '~/widgets/sandbox'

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

  it('is stable across theme color changes — a recolor is pushed live, not rebuilt', () => {
    // Colors are intentionally NOT folded into the key: a recolor is delivered to
    // the live iframe via 'theme:update' (ctx.onThemeChange) instead of swapping
    // the element. The key carries only code length + hash + the light/dark flag.
    expect(frameKey('CODE', true)).toBe(frameKey('CODE', true))
    expect(frameKey('CODE', true)).toBe(`d:${'CODE'.length}.${hash('CODE')}`)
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

  it('wires the live-theme channel (theme:update handler + onThemeChange on ctx)', () => {
    expect(SANDBOX_SRCDOC).toContain("m.type === 'theme:update'") // applies a pushed theme
    expect(SANDBOX_SRCDOC).toContain('onThemeChange') // exposed on the render ctx
    expect(SANDBOX_SRCDOC).toContain('theme: currentTheme') // ctx.theme is the live object
  })

  it('wires the capture channel for Download image (request in, result out)', () => {
    expect(SANDBOX_SRCDOC).toContain("m.type === 'capture:request'") // host asks for a PNG
    expect(SANDBOX_SRCDOC).toContain("type:'capture:result'") // pixels posted back
    expect(SANDBOX_SRCDOC).toContain('html-to-image') // rasterizer pulled from the CDN
  })

  it('wires the host-rendered media embed channel', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'embed:request'")
    expect(SANDBOX_SRCDOC).toContain("web: (params) => embedRequest('web', params)")
    expect(SANDBOX_SRCDOC).toContain("m.type === 'data:response' || m.type === 'embed:response'")
    expect(SANDBOX_SRCDOC).toContain('embed, theme: currentTheme')
  })
})
