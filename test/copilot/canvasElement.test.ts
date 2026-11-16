// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { BOARD_ELEMENT_KINDS, BOARD_NOTE_COLORS } from '~/utils/dashboard/boardElement'
import {
  CANVAS_ELEMENT_CONTENT_MAX,
  canvasElementPatch,
  createCanvasElement,
  parseCanvasElementInput
} from '~/copilot/canvasElement'

describe('parseCanvasElementInput', () => {
  it.each(BOARD_ELEMENT_KINDS)('accepts the existing board kind %s', kind => {
    const media = kind === 'image' || kind === 'video'
    expect(parseCanvasElementInput({ kind, ...(media ? { src: 'https://cdn.example.com/media' } : {}) }).kind).toBe(kind)
  })

  it('keeps exact text and explicit styles, including false and empty theme values', () => {
    const input = {
      kind: 'arrow', content: '  First line\n<plain text>  ', color: '', fontSize: 24,
      thickness: 4, filled: false, dir: 'du', above: false,
      geometry: { fx: 1.2, fy: 0.4, fw: 0.3, fh: 0.2 }
    }
    const before = structuredClone(input)
    const parsed = parseCanvasElementInput(input)
    expect(parsed).toEqual(input)
    expect(canvasElementPatch(parsed)).toEqual({
      content: input.content, color: '', fontSize: 24, thickness: 4,
      filled: false, dir: 'du', above: false, ...input.geometry
    })
    expect(input).toEqual(before)
  })

  it.each(['#abc', '#12ABef', '#ff000080'])('accepts a hex color %s', color => {
    expect(parseCanvasElementInput({ kind: 'rect', color }).color).toBe(color)
  })

  it.each([
    {}, { kind: 'sticky note' }, { kind: 'rectangle' }, { kind: 'script' },
    { kind: 'text', content: 2 }, { kind: 'text', content: 'x'.repeat(CANVAS_ELEMENT_CONTENT_MAX + 1) },
    { kind: 'text', color: 'red; background:url(x)' }, { kind: 'text', color: '#ab' },
    { kind: 'text', fontSize: '16' }, { kind: 'text', fontSize: 9 }, { kind: 'text', fontSize: 49 },
    { kind: 'line', thickness: 0 }, { kind: 'line', thickness: 13 }, { kind: 'line', thickness: Infinity },
    { kind: 'line', dir: 'diagonal' }, { kind: 'rect', filled: 'false' }, { kind: 'text', above: 1 },
    { kind: 'text', geometry: null }, { kind: 'text', geometry: [] },
    { kind: 'text', geometry: { fx: 0, fy: 0, fw: 0.2 } },
    { kind: 'text', geometry: { fx: -1, fy: 0, fw: 0.2, fh: 0.2 } },
    { kind: 'text', geometry: { fx: 101, fy: 0, fw: 0.2, fh: 0.2 } },
    { kind: 'text', geometry: { fx: 0, fy: 0, fw: 0, fh: 0.2 } },
    { kind: 'text', geometry: { fx: 0, fy: 0, fw: 11, fh: 0.2 } },
    { kind: 'text', geometry: { fx: 0, fy: '0', fw: 0.2, fh: 0.2 } },
    { kind: 'text', geometry: { fx: 0, fy: NaN, fw: 0.2, fh: 0.2 } }
  ])('rejects malformed insertion input %# before any mutation', input => {
    expect(() => parseCanvasElementInput(input)).toThrow()
  })

  it.each(['image', 'video'])('requires an existing media URL for %s', kind => {
    expect(() => parseCanvasElementInput({ kind })).toThrow(/media URL/)
  })

  it('normalizes a public media URL without fetching or stripping query parameters', () => {
    expect(parseCanvasElementInput({ kind: 'video', src: ' https://CDN.example.com/clip.mp4?token=abc#t=10 ' }).src)
      .toBe('https://cdn.example.com/clip.mp4?token=abc#t=10')
    expect(parseCanvasElementInput({ kind: 'image', src: 'http://8.8.8.8/image.png' }).src).toBe('http://8.8.8.8/image.png')
    expect(parseCanvasElementInput({ kind: 'image', src: 'https://[2606:4700:4700::1111]/image.png' }).src).toContain('[2606:4700:4700::1111]')
  })

  it.each([
    '', '/image.png', 'file:///tmp/image.png', 'data:image/png;base64,AAAA', 'blob:https://example.com/id',
    'javascript:alert(1)', 'https://user:password@example.com/image.png',
    'http://localhost/a', 'http://LOCALHOST./a', 'http://a.localhost/a', 'http://printer.local/a',
    'http://cdn.internal/a', 'http://router.home/a', 'http://nas.lan/a', 'http://intranet/a',
    'http://127.0.0.1/a', 'http://127.1/a', 'http://2130706433/a', 'http://0x7f000001/a',
    'http://0.0.0.0/a', 'http://10.1.2.3/a', 'http://172.16.0.1/a', 'http://192.168.1.1/a',
    'http://169.254.169.254/a', 'http://100.64.0.1/a', 'http://224.0.0.1/a',
    'http://[::]/a', 'http://[::1]/a', 'http://[fd00::1]/a', 'http://[fe80::1]/a',
    'http://[fec0::1]/a', 'http://[ff02::1]/a', 'http://[::ffff:127.0.0.1]/a', 'http://[::ffff:c0a8:1]/a'
  ])('rejects unsafe or local media URL %s', src => {
    expect(() => parseCanvasElementInput({ kind: 'image', src })).toThrow()
  })
})

describe('createCanvasElement', () => {
  it('uses the board defaults and its usual centered footprint', () => {
    const element = createCanvasElement({ kind: 'text' }, 'el1', { w: 1000, h: 500 })
    expect(element).toMatchObject({
      id: 'el1', kind: 'text', content: '', src: '', color: '',
      fontSize: 16, thickness: 2, filled: true, dir: 'h'
    })
    expect(element.fx).toBeCloseTo(0.37)
    expect(element.fy).toBeCloseTo(0.38)
    expect(element.fw).toBeCloseTo(0.26)
    expect(element.fh).toBeCloseTo(0.24)
    expect(createCanvasElement({ kind: 'note' }, 'note', { w: 1000, h: 500 }).color).toBe(BOARD_NOTE_COLORS[0])
  })

  it.each([
    { zoom: 0.5, fx: 0.87, fy: 0.88 },
    { zoom: 2, fx: 0.12, fy: 0.13 }
  ])('centers in the visible canvas at zoom $zoom while keeping content size', ({ zoom, fx, fy }) => {
    const element = createCanvasElement({ kind: 'text' }, 'el1', { w: 1000, h: 500 }, zoom)
    expect(element.fx).toBeCloseTo(fx)
    expect(element.fy).toBeCloseTo(fy)
    expect(element.fw).toBeCloseTo(0.26)
    expect(element.fh).toBeCloseTo(0.24)
  })

  it('uses explicit geometry and styling without substituting defaults for false', () => {
    const input = parseCanvasElementInput({
      kind: 'ellipse', content: 'Milestone', color: '#abc', filled: false, above: true,
      geometry: { fx: 0.2, fy: 0.3, fw: 0.4, fh: 0.5 }
    })
    expect(createCanvasElement(input, 'shape', { w: 1000, h: 500 }, 2)).toMatchObject({
      id: 'shape', kind: 'ellipse', content: 'Milestone', color: '#abc', filled: false, above: true,
      fx: 0.2, fy: 0.3, fw: 0.4, fh: 0.5
    })
  })
})
