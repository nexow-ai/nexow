// @vitest-environment node
//
// read_widget's readout (app/copilot/widgetReadout.ts). It used to be the widget's
// ctx.setState only — `{}` for most widgets, which derive everything from live data —
// so the Copilot could not explain, review or debug a widget it was asked about. The
// source is read in chunks: each result says where to continue, and the last one says
// the source has ended, so the model reads as far as it needs and stops with the code.

import { describe, it, expect } from 'vitest'
import { READOUT_CHUNK_CHARS, formatWidgetReadout, widgetSourceStream } from '~/copilot/widgetReadout'

const files = [
  { path: 'index.js', code: 'import { draw } from "./chart.js"\nexport function render(ctx) { draw(ctx) }' },
  { path: 'chart.js', code: 'export function draw(ctx) { ctx.root.textContent = "chart" }' }
]

/** Follow the `offset N` hints exactly as the model would, until the source ends. */
function readAll(code: string) {
  const version = { id: 'v1', code, files: [{ path: 'index.js', code }] }
  const reads: string[] = []
  let offset = 0
  for (let i = 0; i < 20; i++) {
    const text = formatWidgetReadout({ widgetId: 'w1', version, state: {}, offset })
    reads.push(text)
    const next = text.match(/and offset (\d+)\./)
    if (!next) break
    offset = Number(next[1])
  }
  return reads
}

describe('formatWidgetReadout', () => {
  it('opens with the card — title, version, prompt, state — then the whole small tree, and says it ended', () => {
    const text = formatWidgetReadout({
      widgetId: 'w1',
      title: 'BTC chart',
      version: { id: 'v2', prompt: 'Velas de BTC con volumen', code: files[0]!.code, files, createdAt: Date.parse('2026-10-06T10:00:00Z') },
      versionCount: 2,
      state: {}
    })
    expect(text).toContain('Widget w1 — "BTC chart"')
    expect(text).toContain('Active version v2 (2 versions in history), built 2026-10-06T10:00:00.000Z.')
    expect(text).toContain('Built from the prompt: Velas de BTC con volumen')
    expect(text).toContain('Runtime state (ctx.setState): {}')
    expect(text).toContain('(2 files: index.js, chart.js)')
    expect(text).toContain('--- index.js (')
    expect(text).toContain('--- chart.js (')
    expect(text).toContain('End of source — this is the whole widget.')
    expect(text).not.toContain('source continues')
  })

  it('reads a single-file (legacy) version through its `code`', () => {
    const text = formatWidgetReadout({ widgetId: 'w1', version: { id: 'v1', code: 'export function render() {}' }, state: { sym: 'ETH' } })
    expect(text).toContain('(1 file: index.js)')
    expect(text).toContain('export function render() {}')
    expect(text).toContain('{"sym":"ETH"}')
  })

  it('reads a large widget in chunks that cover the source exactly once and then stop', () => {
    // ~118k chars, like the CQF widget the user tested: two reads.
    const code = Array.from({ length: 118_000 / 20 }, (_, i) => `/*${String(i).padStart(16, '0')}*/`).join('')
    const reads = readAll(code)
    expect(reads).toHaveLength(Math.ceil(widgetSourceStream([{ path: 'index.js', code }]).length / READOUT_CHUNK_CHARS))
    expect(reads.at(-1)).toContain('End of source — this is the whole widget.')
    for (const r of reads.slice(0, -1)) expect(r).toContain('source continues')
    // Only the first read carries the card.
    expect(reads.filter((r) => r.includes('Runtime state'))).toHaveLength(1)
    // Stitching the chunks back gives the stream with no gap and no overlap.
    const chunks = reads.map((r) => r.split('\n\n').slice(1, -1).join('\n\n'))
    expect(chunks.join('')).toBe(widgetSourceStream([{ path: 'index.js', code }]))
  })

  it('takes at most five reads for the largest allowed widget (MAX_TREE_CHARS)', () => {
    expect(readAll('x'.repeat(300_000 - 40)).length).toBeLessThanOrEqual(6)
  })

  it('answers an offset past the end with "no more code" instead of an empty chunk', () => {
    const text = formatWidgetReadout({ widgetId: 'w1', version: { id: 'v1', code: 'abc' }, state: {}, offset: 10_000 })
    expect(text).toContain('End of source')
    expect(text).toContain('There is no more code')
    expect(text).not.toContain('abc')
  })

  it('treats a missing, negative or garbage offset as the start', () => {
    for (const offset of [undefined, -5, Number.NaN]) {
      expect(formatWidgetReadout({ widgetId: 'w1', version: { id: 'v1', code: 'abc' }, state: {}, offset })).toContain('Runtime state')
    }
  })

  it('says so when the widget has not built anything yet', () => {
    const text = formatWidgetReadout({ widgetId: 'w1', title: 'Nuevo', version: null, state: {} })
    expect(text).toContain('No built version yet')
  })
})
