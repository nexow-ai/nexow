// @vitest-environment node
import { describe, it, expect } from 'vitest'
import mammoth from 'mammoth'
import {
  DOCX_MIME,
  decodeDataUri,
  fitImageSize,
  placedFromDataUri,
  sniffImage,
  tiptapToDocx,
  type TiptapNode
} from '~/files/docxConvert'
import { MAMMOTH_STYLE_MAP, inspectDocx, zipEntries, zipText } from '~/files/docxInspect'

// A 2×1 red PNG.
const PNG_2x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEklEQVR4nGP4z8DwHwyBNMN/AE5ZBfu7sAEJAAAAAElFTkSuQmCC'

const text = (t: string, ...marks: (string | { type: string; attrs?: Record<string, unknown> })[]): TiptapNode => ({
  type: 'text',
  text: t,
  ...(marks.length ? { marks: marks.map((m) => (typeof m === 'string' ? { type: m } : m)) } : {})
})
const p = (...content: TiptapNode[]): TiptapNode => ({ type: 'paragraph', content })
const li = (...content: TiptapNode[]): TiptapNode => ({ type: 'listItem', content })
const cell = (type: 'tableCell' | 'tableHeader', t: string, attrs?: Record<string, unknown>): TiptapNode => ({ type, attrs, content: [p(text(t))] })

async function roundTrip(doc: TiptapNode) {
  const blob = await tiptapToDocx(doc)
  const buffer = Buffer.from(await blob.arrayBuffer())
  const html = await mammoth.convertToHtml({ buffer }, { styleMap: MAMMOTH_STYLE_MAP })
  const raw = await mammoth.extractRawText({ buffer })
  return { blob, buffer, html: html.value, messages: html.messages, raw: raw.value }
}

const sample: TiptapNode = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [text('Quarterly report')] },
    { type: 'heading', attrs: { level: 2 }, content: [text('Summary')] },
    p(text('Revenue was '), text('up', 'bold'), text(' and '), text('costs', 'italic'), text(' were '), text('flat', 'underline'), text('; '), text('old plan', 'strike'), text('.')),
    p(text('Read '), text('the details', { type: 'link', attrs: { href: 'https://example.com/report' } }), text(' online.')),
    {
      type: 'bulletList',
      content: [
        li(p(text('First bullet'))),
        li(p(text('Second bullet')), { type: 'bulletList', content: [li(p(text('Nested bullet')))] })
      ]
    },
    { type: 'orderedList', content: [li(p(text('Step one'))), li(p(text('Step two')))] },
    {
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('tableHeader', 'Region'), cell('tableHeader', 'Sales')] },
        { type: 'tableRow', content: [cell('tableCell', 'North'), cell('tableCell', '42')] },
        { type: 'tableRow', content: [cell('tableCell', 'Total', { colspan: 2 })] }
      ]
    },
    { type: 'blockquote', content: [p(text('A quoted line'))] },
    { type: 'codeBlock', content: [text('const a = 1\nconst b = 2')] },
    { type: 'horizontalRule' },
    p(text('Line one'), { type: 'hardBreak' }, text('Line two'), text(' and '), text('inline()', 'code')),
    p({ type: 'image', attrs: { src: PNG_2x1, alt: 'A red dot' } })
  ]
}

describe('tiptapToDocx', () => {
  it('writes a .docx Blob', async () => {
    const blob = await tiptapToDocx(sample)
    expect(blob.type).toBe(DOCX_MIME)
    expect(blob.size).toBeGreaterThan(1000)
    // A zip, with the main document part in it.
    const bytes = new Uint8Array(await blob.arrayBuffer())
    expect(zipEntries(bytes).has('word/document.xml')).toBe(true)
  })

  it('keeps headings, marks, links, lists, tables, quotes, code and images through mammoth', async () => {
    const { html, raw, messages } = await roundTrip(sample)
    expect(html).toContain('<h1>Quarterly report</h1>')
    expect(html).toContain('<h2>Summary</h2>')
    expect(html).toContain('<strong>up</strong>')
    expect(html).toContain('<em>costs</em>')
    expect(html).toContain('<u>flat</u>')
    expect(html).toContain('<s>old plan</s>')
    expect(html).toContain('<a href="https://example.com/report">the details</a>')
    expect(html).toMatch(/<ul><li>First bullet<\/li><li>Second bullet<ul><li>Nested bullet<\/li><\/ul><\/li><\/ul>/)
    expect(html).toContain('<ol><li>Step one</li><li>Step two</li></ol>')
    expect(html).toMatch(/<table>[\s\S]*Region[\s\S]*Sales[\s\S]*North[\s\S]*42[\s\S]*<td colspan="2"><p>Total<\/p><\/td>[\s\S]*<\/table>/)
    expect(html).toContain('<blockquote><p>A quoted line</p></blockquote>')
    expect(html).toContain('<pre>const a = 1\nconst b = 2</pre>')
    expect(html).toContain('Line one<br />Line two')
    expect(html).toContain('<code>inline()</code>')
    expect(html).toMatch(/<img alt="A red dot" src="data:image\/png;base64,/)
    expect(raw).toContain('Quarterly report')
    expect(raw).toContain('Nested bullet')
    // The converter's own styles read back without "unrecognised style" warnings.
    expect(messages.map((m) => m.message)).toEqual([])
  })

  it('marks leading header rows as repeating header rows', async () => {
    const { html } = await roundTrip(sample)
    expect(html).toMatch(/<thead><tr><th><p>Region<\/p><\/th><th><p>Sales<\/p><\/th><\/tr><\/thead>/)
  })

  it('restarts numbering for each separate ordered list', async () => {
    const doc: TiptapNode = {
      type: 'doc',
      content: [
        { type: 'orderedList', content: [li(p(text('a1'))), li(p(text('a2')))] },
        p(text('between')),
        { type: 'orderedList', content: [li(p(text('b1')))] }
      ]
    }
    const { buffer } = await roundTrip(doc)
    const bytes = new Uint8Array(buffer)
    const xml = await zipText(bytes, zipEntries(bytes), 'word/document.xml')
    const numIds = [...(xml ?? '').matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((m) => m[1])
    expect(numIds).toHaveLength(3)
    expect(numIds[0]).toBe(numIds[1])
    expect(numIds[2]).not.toBe(numIds[0])
  })

  it('keeps an empty document valid', async () => {
    const { raw } = await roundTrip({ type: 'doc', content: [] })
    expect(raw.trim()).toBe('')
  })

  it('drops unsafe links but keeps their text', async () => {
    const { html } = await roundTrip({
      type: 'doc',
      content: [p(text('click', { type: 'link', attrs: { href: 'javascript:alert(1)' } }))]
    })
    expect(html).toContain('<p>click</p>')
    expect(html).not.toContain('javascript:')
  })

  it('asks resolveImage for images it cannot embed, and skips them when it returns null', async () => {
    const asked: string[] = []
    const doc: TiptapNode = {
      type: 'doc',
      content: [p(text('before'), { type: 'image', attrs: { src: 'https://example.com/a.webp' } }, text('after'))]
    }
    const blob = await tiptapToDocx(doc, { resolveImage: async (src) => { asked.push(src); return null } })
    const html = (await mammoth.convertToHtml({ buffer: Buffer.from(await blob.arrayBuffer()) })).value
    expect(asked).toEqual(['https://example.com/a.webp'])
    expect(html).toContain('<p>beforeafter</p>')
  })

  it('carries the source page size and margins', async () => {
    const blob = await tiptapToDocx(p(text('x')), {
      baseline: { page: { width: 15840, height: 12240, landscape: true, margin: { top: 720, right: 720, bottom: 720, left: 720 } }, font: 'Aptos', size: 24 }
    })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const inspected = await inspectDocx(bytes)
    expect(inspected.baseline.page).toMatchObject({ width: 15840, height: 12240, landscape: true, margin: { top: 720, left: 720 } })
    expect(inspected.baseline.font).toBe('Aptos')
    expect(inspected.baseline.size).toBe(24)
  })
})

describe('image helpers', () => {
  it('decodes data URIs and sniffs PNG size', () => {
    const decoded = decodeDataUri(PNG_2x1)
    expect(decoded?.mime).toBe('image/png')
    expect(sniffImage(decoded!.bytes)).toEqual({ type: 'png', width: 2, height: 1 })
    expect(placedFromDataUri(PNG_2x1)).toMatchObject({ type: 'png', width: 2, height: 1 })
    expect(placedFromDataUri('https://example.com/a.png')).toBeNull()
    expect(placedFromDataUri('data:image/webp;base64,UklGRg==')).toBeNull()
  })

  it('sniffs JPEG, GIF and BMP sizes', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40, 0x03, 0, 0, 0, 0])
    expect(sniffImage(jpeg)).toEqual({ type: 'jpg', width: 64, height: 32 })
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x0a, 0x00, 0x05, 0x00])
    expect(sniffImage(gif)).toEqual({ type: 'gif', width: 10, height: 5 })
    const bmp = new Uint8Array(26)
    bmp.set([0x42, 0x4d])
    new DataView(bmp.buffer).setInt32(18, 7, true)
    new DataView(bmp.buffer).setInt32(22, -3, true)
    expect(sniffImage(bmp)).toEqual({ type: 'bmp', width: 7, height: 3 })
  })

  it('fits images to the text width, keeping their shape', () => {
    expect(fitImageSize({ width: 1200, height: 600 }, {}, 600)).toEqual({ width: 600, height: 300 })
    expect(fitImageSize({ width: 100, height: 50 }, {}, 600)).toEqual({ width: 100, height: 50 })
    expect(fitImageSize({ width: 100, height: 50 }, { width: 200 }, 600)).toEqual({ width: 200, height: 100 })
  })
})
