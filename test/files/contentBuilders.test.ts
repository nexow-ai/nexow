// @vitest-environment node
import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { buildBook, toWorkbook, writeXlsx } from '~/files/sheetBuild'
import { SheetBook } from '~/files/sheetModel'
import { markdownToTiptap, markdownImageSrcs, parseInline } from '~/files/markdownToTiptap'
import { tiptapToDocx } from '~/files/docxConvert'

describe('buildBook / sheet round trip', () => {
  it('types cells like the editor and recalculates formulas on open', () => {
    const built = buildBook([{
      name: 'Q1: Budget/2026',
      rows: [['Item', 'Cost', 'Share'], ['Rent', '1200', '40%'], ['Food', 450.5, '2026-01-31'], ['Total', '=SUM(B2:B3)', true]]
    }])
    expect(built.warnings).toEqual([])
    expect(built.sheets[0]!.name).toBe('Q1 Budget 2026')
    const wb = toWorkbook(XLSX, built)
    const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
    const book = SheetBook.fromWorkbook(XLSX.read(bytes, { type: 'array' }))
    expect(book.text(0, 1, 1)).toBe('1200')
    expect(book.cell(0, 1, 2)).toMatchObject({ t: 'n', v: 0.4 })
    expect(book.cell(0, 2, 2)?.t).toBe('n')
    expect(book.cell(0, 3, 2)).toMatchObject({ t: 'b', v: true })
    expect(book.cell(0, 3, 1)?.f).toBe('SUM(B2:B3)')
    expect(Number(book.cell(0, 3, 1)?.v)).toBeCloseTo(1650.5)
  })

  it('keeps a broken formula as text and says where', () => {
    const built = buildBook([{ name: 'S', rows: [['=SUM(((']] }])
    expect(built.sheets[0]!.cells[0]![0]).toMatchObject({ t: 's', v: '=SUM(((' })
    expect(built.warnings.join()).toMatch(/S!A1/)
  })

  it('forces text with a leading apostrophe and dedupes sheet names', () => {
    const built = buildBook([{ name: 'A', rows: [["'007"]] }, { name: 'a', rows: [] }, { name: '', rows: [] }])
    expect(built.sheets[0]!.cells[0]![0]).toMatchObject({ t: 's', v: '007' })
    expect(built.sheets.map((s) => s.name)).toEqual(['A', 'a 2', 'Sheet3'])
  })

  it('caps rows and columns, and rejects empty input', () => {
    const rows = Array.from({ length: 1100 }, () => Array.from({ length: 70 }, () => 'x'))
    const b = buildBook([{ name: 'Big', rows }])
    expect(b.sheets[0]!.rows).toBe(1000)
    expect(b.sheets[0]!.cols).toBe(60)
    expect(b.warnings.length).toBeGreaterThanOrEqual(2)
    expect(buildBook([]).sheets).toHaveLength(0)
  })

  it('writes a real xlsx blob', async () => {
    const blob = writeXlsx(XLSX, buildBook([{ name: 'S', rows: [['a', 'b']], widths: [20, 10] }]))
    const buf = new Uint8Array(await blob.arrayBuffer())
    expect(buf[0]).toBe(0x50) // zip "PK"
    expect(blob.size).toBeGreaterThan(500)
  })
})

describe('markdownToTiptap', () => {
  it('parses blocks', () => {
    const { json } = markdownToTiptap([
      '# Title', '', 'Some **bold** and *italic* with `code` and [a link](https://x.dev).', '',
      '- one', '- two', '  - nested', '', '1. first', '2. second', '', '> quoted', '', '---', '',
      '```js', 'const a = 1', '```', '', '| A | B |', '| - | - |', '| 1 | 2 |', '| 3 |'
    ].join('\n'))
    const types = json.content!.map((n) => n.type)
    expect(types).toEqual(['heading', 'paragraph', 'bulletList', 'orderedList', 'blockquote', 'horizontalRule', 'codeBlock', 'table'])
    expect(json.content![0]!.attrs).toEqual({ level: 1 })
    const list = json.content![2]!
    expect(list.content).toHaveLength(2)
    expect(list.content![1]!.content![1]!.type).toBe('bulletList')
    const table = json.content![7]!
    expect(table.content![0]!.content![0]!.type).toBe('tableHeader')
    // Short rows are padded to the header width.
    expect(table.content![2]!.content).toHaveLength(2)
  })

  it('parses inline marks, nesting, links and unsafe hrefs', () => {
    const n = parseInline('a **b *c*** [x](https://ok.dev) [y](javascript:alert(1)) ~~z~~ 2*3')
    const flat = n.map((x) => `${x.text}|${(x.marks ?? []).map((m) => m.type).join('+')}`)
    expect(flat).toContain('b |bold')
    expect(flat).toContain('c|bold+italic')
    expect(flat).toContain('x|link')
    expect(flat.find((f) => f.startsWith('y|'))).toBe('y|')
    expect(flat).toContain('z|strike')
    expect(n.map((x) => x.text).join('')).toContain('2*3')
  })

  it('only embeds images it was given, and reports the rest', () => {
    const md = '![logo](https://a/logo.png)\n\n![gone](https://a/gone.png)'
    expect(markdownImageSrcs(md)).toEqual(['https://a/logo.png', 'https://a/gone.png'])
    const { json, skippedImages } = markdownToTiptap(md, { images: { 'https://a/logo.png': 'data:image/png;base64,AAAA' } })
    expect(json.content).toHaveLength(1)
    expect(json.content![0]).toMatchObject({ type: 'image', attrs: { src: 'data:image/png;base64,AAAA', alt: 'logo' } })
    expect(skippedImages).toEqual(['https://a/gone.png'])
  })

  it('always returns a document, and flags truncation', () => {
    expect(markdownToTiptap('').json.content).toEqual([{ type: 'paragraph' }])
    expect(markdownToTiptap('x\n\n'.repeat(900)).truncated).toBe(true)
  })

  it('round-trips into a real .docx', async () => {
    const { json } = markdownToTiptap('# Report\n\nHello **world**.\n\n- a\n- b\n\n| A | B |\n| - | - |\n| 1 | 2 |')
    const blob = await tiptapToDocx(json)
    const buf = new Uint8Array(await blob.arrayBuffer())
    expect(buf[0]).toBe(0x50)
    expect(blob.size).toBeGreaterThan(2000)
  })
})
