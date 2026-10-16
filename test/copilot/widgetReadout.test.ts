// @vitest-environment node
//
// read_widget's readout (app/copilot/widgetReadout.ts). It used to be the widget's
// ctx.setState only — `{}` for most widgets, which derive everything from live data —
// so the Copilot could not explain, review or debug a widget it was asked about.

import { describe, it, expect } from 'vitest'
import { READOUT_CODE_CHARS, formatWidgetReadout } from '~/copilot/widgetReadout'

describe('formatWidgetReadout', () => {
  it('carries the title, the prompt, the active version and every file of its source', () => {
    const text = formatWidgetReadout({
      widgetId: 'w1',
      title: 'BTC chart',
      version: {
        id: 'v2',
        prompt: 'Velas de BTC con volumen',
        code: 'import { draw } from "./chart.js"\nexport function render(ctx) { draw(ctx) }',
        files: [
          { path: 'index.js', code: 'import { draw } from "./chart.js"\nexport function render(ctx) { draw(ctx) }' },
          { path: 'chart.js', code: 'export function draw(ctx) { ctx.root.textContent = "chart" }' }
        ],
        createdAt: Date.parse('2026-10-06T10:00:00Z')
      },
      versionCount: 2,
      state: {}
    })
    expect(text).toContain('Widget w1 — "BTC chart"')
    expect(text).toContain('Active version v2 (2 versions in history), built 2026-10-06T10:00:00.000Z.')
    expect(text).toContain('Built from the prompt: Velas de BTC con volumen')
    expect(text).toContain('Source: 2 files')
    expect(text).toContain('--- index.js\nimport { draw }')
    expect(text).toContain('--- chart.js\nexport function draw')
    expect(text).toContain('Runtime state (ctx.setState): {}')
  })

  it('reads a single-file (legacy) version through its `code`', () => {
    const text = formatWidgetReadout({ widgetId: 'w1', version: { id: 'v1', code: 'export function render() {}' }, state: { sym: 'ETH' } })
    expect(text).toContain('Source: 1 file')
    expect(text).toContain('--- index.js\nexport function render() {}')
    expect(text).toContain('{"sym":"ETH"}')
  })

  it('caps the code it hands the model and says what was cut', () => {
    const big = 'x'.repeat(READOUT_CODE_CHARS + 500)
    const text = formatWidgetReadout({
      widgetId: 'w1',
      version: { id: 'v1', code: big, files: [{ path: 'index.js', code: big }, { path: 'extra.js', code: 'y' }] },
      state: {}
    })
    expect(text).toContain(`(showing the first ${READOUT_CODE_CHARS})`)
    expect(text).toContain('… (truncated, 500 more chars)')
    expect(text).toContain('--- extra.js (1 chars, omitted: code budget spent)')
    expect(text.length).toBeLessThan(READOUT_CODE_CHARS + 2_000)
  })

  it('says so when the widget has not built anything yet', () => {
    const text = formatWidgetReadout({ widgetId: 'w1', title: 'Nuevo', version: null, state: {} })
    expect(text).toContain('No built version yet')
  })
})
