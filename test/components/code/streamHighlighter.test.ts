// @vitest-environment node
// The build stage's incremental highlighter, against REAL Shiki: feeding a module in
// pieces must produce exactly what one whole-module pass does — including constructs
// that span lines (a template literal, a block comment), which is what the carried
// grammar state is for.
import { describe, it, expect } from 'vitest'
import { highlightCode, streamHighlighter } from '~/components/code/highlight.client'

const MODULE = [
  '/* a block comment',
  '   spanning lines */',
  'export async function render(ctx) {',
  '  const html = `',
  '    <div class="price">${ctx.price}</div>',
  '  `',
  "  const s = 'done' // tail",
  '  return html',
  '}',
  ''
].join('\n')

describe('streamHighlighter', () => {
  it('matches a whole-module pass when fed the module in pieces', async () => {
    const highlight = streamHighlighter('js')
    for (let n = 7; n < MODULE.length; n += 7) await highlight(MODULE.slice(0, n))
    const streamed = await highlight(MODULE)
    expect(streamed).toEqual((await highlightCode(MODULE, 'js')).split('\n'))
  })

  it('starts over when the code is not an extension of the last call', async () => {
    const highlight = streamHighlighter('js')
    await highlight('const a = `open\nstill open')
    // A different file: the open template literal must not leak into it.
    const next = await highlight('const b = 1\n')
    expect(next).toEqual((await highlightCode('const b = 1\n', 'js')).split('\n'))
  })
})
