// The read-only formats (legacy .doc, PowerPoint) and the wire payload (fileContent), on
// files built here with SheetJS — the same library the app ships for both containers.
import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { docText } from '~/files/docText'
import { readPptx, slidesText } from '~/files/pptxSlides'
import { fileContent } from '~/files/fileContent'

const CFB = (XLSX as unknown as { CFB: any }).CFB

function container(files: Record<string, Uint8Array | string>, fileType?: 'zip'): ArrayBuffer {
  const cfb = CFB.utils.cfb_new()
  for (const [name, data] of Object.entries(files)) {
    CFB.utils.cfb_add(cfb, `/${name}`, typeof data === 'string' ? new TextEncoder().encode(data) : data)
  }
  const out: number[] | Uint8Array = CFB.write(cfb, { type: 'array', ...(fileType ? { fileType } : {}) })
  return Uint8Array.from(out).buffer
}

/** A .doc whose piece table has one UTF-16 piece and one cp1252 ("compressed") piece. */
function wordDoc(utf16: string, latin: string): ArrayBuffer {
  const word = new Uint8Array(0x800)
  const w = new DataView(word.buffer)
  w.setUint16(0, 0xa5ec, true)
  const fc16 = 0x400
  for (let i = 0; i < utf16.length; i++) w.setUint16(fc16 + i * 2, utf16.charCodeAt(i), true)
  const fc8 = 0x600
  for (let i = 0; i < latin.length; i++) word[fc8 + i] = latin.charCodeAt(i)

  const pieces = 2
  const lcb = (pieces + 1) * 4 + pieces * 8
  const table = new Uint8Array(5 + lcb)
  const t = new DataView(table.buffer)
  table[0] = 0x02
  t.setUint32(1, lcb, true)
  const cps = [0, utf16.length, utf16.length + latin.length]
  cps.forEach((cp, i) => t.setUint32(5 + i * 4, cp, true))
  const pcd = 5 + (pieces + 1) * 4
  t.setUint32(pcd + 2, fc16, true)
  t.setUint32(pcd + 8 + 2, (fc8 * 2) | 0x40000000, true)
  w.setUint32(0x01a2, 0, true)
  w.setUint32(0x01a6, table.length, true)
  return container({ WordDocument: word, '0Table': table })
}

describe('docText', () => {
  it('reads both kinds of piece and drops field instructions', async () => {
    const text = await docText(wordDoc('Hello world\r', '\u0013 HYPERLINK x \u0014Café\u0015 ok\r'))
    expect(text).toBe('Hello world\nCafé ok')
  })

  it('refuses what is not a Word document', async () => {
    await expect(docText(container({ Other: new Uint8Array(4) }))).rejects.toThrow()
  })
})

describe('readPptx', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const slide = (title: string, body: string, pic = '') => `<p:sld><p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:txBody><a:p><a:r><a:t>${body}</a:t></a:r><a:r><a:t> &amp; more</a:t></a:r></a:p></p:txBody></p:sp>
    ${pic ? `<p:pic><p:blipFill><a:blip r:embed="${pic}"/></p:blipFill></p:pic>` : ''}
  </p:spTree></p:cSld></p:sld>`

  it('reads slides in deck order with their title, text and pictures', async () => {
    const deck = container({
      'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId9"/><p:sldId id="257" r:id="rId8"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId8" Type="http://x/slide" Target="slides/slide1.xml"/><Relationship Id="rId9" Type="http://x/slide" Target="slides/slide2.xml"/></Relationships>',
      'ppt/slides/slide1.xml': slide('Second', 'Body two'),
      'ppt/slides/slide2.xml': slide('First', 'Body one', 'rId1'),
      'ppt/slides/_rels/slide2.xml.rels': '<Relationships><Relationship Id="rId1" Type="http://x/image" Target="../media/image1.png"/></Relationships>',
      'ppt/media/image1.png': PNG
    }, 'zip')
    const slides = await readPptx(deck)
    expect(slides.map((s) => s.title)).toEqual(['First', 'Second'])
    expect(slides[0]!.paragraphs).toEqual(['Body one & more'])
    expect(slides[0]!.images).toEqual([{ mime: 'image/png', bytes: PNG }])
    expect(slides[1]!.images).toEqual([])
    expect(slidesText(slides)).toBe('Slide 1: First\nBody one & more\n\nSlide 2: Second\nBody two & more')
  })
})

describe('fileContent', () => {
  const meta = (kind: 'excel' | 'text', ext: string) => ({ name: `f.${ext}`, kind, ext, mime: 'x', size: 1 })

  it('hands a workbook over as rows', async () => {
    const csv = new TextEncoder().encode('month,sales\nJan,10\nFeb,12\n').buffer
    const content = await fileContent(meta('excel', 'csv'), csv)
    expect(content.sheets?.[0]?.rows).toEqual([['month', 'sales'], ['Jan', 10], ['Feb', 12]])
  })

  it('hands a text file over as text', async () => {
    const content = await fileContent(meta('text', 'md'), new TextEncoder().encode('# Notes').buffer)
    expect(content).toMatchObject({ name: 'f.md', kind: 'text', text: '# Notes' })
  })
})
