// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  StandardFonts,
  decodePDFRawStream,
  degrees,
  type PDFPage
} from 'pdf-lib'
import { applyPdfEdits, deletePage, hasEdits, initialPages, movePage, pagesChanged, rotatePage, type PdfEdits } from '~/files/pdfPageOps'
import { PdfEditError, formChanges, readPdfForm } from '~/files/pdfForm'
import { toWinAnsi, type PdfMark } from '~/files/pdfAnnotations'

const SIZES: Array<[number, number]> = [[200, 300], [300, 400], [400, 500]]

/** Three pages of distinct sizes (the size tells which source page ended up where), page 3
 *  already rotated 90°, and a form with one of each field kind. `onDeleted` sits alone on
 *  page 2, which the main test deletes. */
async function fixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const pages = SIZES.map(([w, h], i) => {
    const p = doc.addPage([w, h])
    p.drawText(`page ${i + 1}`, { x: 10, y: 10, size: 12, font })
    return p
  })
  pages[2]!.setRotation(degrees(90))
  const form = doc.getForm()
  const name = form.createTextField('name')
  name.setText('Grace')
  name.addToPage(pages[0]!, { x: 10, y: 200, width: 150, height: 20 })
  form.createCheckBox('agree').addToPage(pages[0]!, { x: 10, y: 170, width: 15, height: 15 })
  const color = form.createDropdown('color')
  color.addOptions(['Red', 'Green', 'Blue'])
  color.select('Red')
  color.addToPage(pages[0]!, { x: 10, y: 140, width: 100, height: 20 })
  const size = form.createRadioGroup('size')
  for (const [i, opt] of ['S', 'M', 'L'].entries()) size.addOptionToPage(opt, pages[0]!, { x: 10 + i * 25, y: 110, width: 15, height: 15 })
  form.createTextField('onDeleted').addToPage(pages[1]!, { x: 10, y: 10, width: 100, height: 20 })
  return doc.save()
}

function contentOf(page: PDFPage): string {
  const contents = page.node.Contents()
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : []
  let out = ''
  for (const ref of refs) {
    const stream = page.doc.context.lookup(ref)
    if (stream instanceof PDFRawStream) out += Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')
  }
  return out
}

const sizeOf = (p: PDFPage) => [Math.round(p.getWidth()), Math.round(p.getHeight())]

describe('page model', () => {
  it('moves, rotates and deletes slots without touching the input', () => {
    const pages = initialPages(3)
    expect(pages).toEqual([{ source: 0, rotation: 0 }, { source: 1, rotation: 0 }, { source: 2, rotation: 0 }])
    const moved = movePage(pages, 0, 2)
    expect(moved.map((s) => s.source)).toEqual([1, 2, 0])
    expect(pages.map((s) => s.source)).toEqual([0, 1, 2])
    expect(movePage(pages, 2, 0).map((s) => s.source)).toEqual([2, 0, 1])
    expect(movePage(pages, 1, 1)).toBe(pages)

    const rotated = rotatePage(rotatePage(pages, 1, -90), 1, -90)
    expect(rotated[1]!.rotation).toBe(180)
    expect(rotatePage(rotatePage(pages, 0, 270), 0, 90)[0]!.rotation).toBe(0)

    expect(deletePage(pages, 1).map((s) => s.source)).toEqual([0, 2])
    const one = initialPages(1)
    expect(deletePage(one, 0)).toBe(one)
  })

  it('knows when the pages differ from the file', () => {
    expect(pagesChanged(initialPages(3), 3)).toBe(false)
    expect(pagesChanged(movePage(initialPages(3), 0, 1), 3)).toBe(true)
    expect(pagesChanged(rotatePage(initialPages(3), 0, 360), 3)).toBe(false)
    expect(pagesChanged(deletePage(initialPages(3), 2), 3)).toBe(true)
    const none: PdfEdits = { pages: initialPages(2), marks: [], form: {} }
    expect(hasEdits(none, 2)).toBe(false)
    expect(hasEdits({ ...none, form: { a: 'x' } }, 2)).toBe(true)
  })
})

describe('readPdfForm', () => {
  it('lists each field kind with its current value', async () => {
    const fields = await readPdfForm(await fixture())
    const by = Object.fromEntries(fields.map((f) => [f.name, f]))
    expect(by.name).toMatchObject({ kind: 'text', value: 'Grace', readOnly: false })
    expect(by.agree).toMatchObject({ kind: 'checkbox', value: false })
    expect(by.color).toMatchObject({ kind: 'dropdown', value: 'Red', options: ['Red', 'Green', 'Blue'] })
    expect(by.size).toMatchObject({ kind: 'radio', value: '', options: ['S', 'M', 'L'] })
    expect(formChanges(fields, { name: 'Grace', agree: true, color: 'Red' })).toEqual({ agree: true })
  })

  it('returns no fields for a document without a form', async () => {
    const doc = await PDFDocument.create()
    doc.addPage()
    expect(await readPdfForm(await doc.save())).toEqual([])
  })
})

describe('applyPdfEdits', () => {
  it('reorders, rotates and deletes pages, fills the form and flattens the marks', async () => {
    const marks: PdfMark[] = [
      { id: 'h', kind: 'highlight', page: 0, color: '#ffd400', rect: { x: 10, y: 20, width: 80, height: 14 } },
      { id: 'i', kind: 'ink', page: 0, color: '#e5372b', width: 2, points: [{ x: 5, y: 5 }, { x: 50, y: 60 }, { x: 90, y: 20 }] },
      { id: 't', kind: 'text', page: 2, color: '#1e5bd8', at: { x: 30, y: 400 }, angle: 90, size: 14, lines: ['Hello', 'world'], width: 40 }
    ]
    const out = await applyPdfEdits(await fixture(), {
      pages: [{ source: 2, rotation: 180 }, { source: 0, rotation: 90 }],
      marks,
      form: { name: 'Ada', agree: true, color: 'Green', size: 'M' }
    })

    const doc = await PDFDocument.load(out)
    const pages = doc.getPages()
    expect(pages.map(sizeOf)).toEqual([[400, 500], [200, 300]])
    // Rotation adds to the page's own: 90 + 180, 0 + 90.
    expect(pages.map((p) => p.getRotation().angle)).toEqual([270, 90])

    const form = doc.getForm()
    expect(form.getTextField('name').getText()).toBe('Ada')
    expect(form.getCheckBox('agree').isChecked()).toBe(true)
    expect(form.getDropdown('color').getSelected()).toEqual(['Green'])
    expect(form.getRadioGroup('size').getSelected()).toBe('M')
    // The field that lived only on the deleted page went with it.
    expect(form.getFieldMaybe('onDeleted')).toBeUndefined()

    // Source page 0 (now second): the highlight's multiply graphics state and the ink stroke.
    const second = contentOf(pages[1]!)
    expect(second).toMatch(/\b1 J\b/)
    expect(second).toMatch(/^f$/m)
    const gs = pages[1]!.node.Resources()!.lookup(PDFName.of('ExtGState'), PDFDict)
    const states = gs.entries().map(([, v]) => doc.context.lookup(v, PDFDict))
    const multiply = states.find((s) => s.get(PDFName.of('BM')) === PDFName.of('Multiply'))
    expect(multiply).toBeTruthy()
    expect((multiply!.get(PDFName.of('ca')) as PDFNumber).asNumber()).toBeCloseTo(0.35)

    // Source page 2 (now first): the note, both lines, in Helvetica's hex encoding.
    const first = contentOf(pages[0]!).toUpperCase()
    expect(first).toContain(Buffer.from('Hello', 'latin1').toString('hex').toUpperCase())
    expect(first).toContain(Buffer.from('world', 'latin1').toString('hex').toUpperCase())
  })

  it('deletes pages without reordering the rest', async () => {
    const out = await applyPdfEdits(await fixture(), { pages: [{ source: 0, rotation: 0 }, { source: 2, rotation: 0 }], marks: [], form: {} })
    const doc = await PDFDocument.load(out)
    expect(doc.getPages().map(sizeOf)).toEqual([[200, 300], [400, 500]])
    expect(doc.getPages()[1]!.getRotation().angle).toBe(90)
  })

  it('keeps a page inherited size when it is moved', async () => {
    const src = await PDFDocument.create()
    src.addPage([100, 100])
    src.addPage([150, 150])
    // Page 1 inherits its MediaBox from the page tree.
    const root = src.catalog.Pages()
    root.set(PDFName.of('MediaBox'), src.context.obj([0, 0, 321, 123]))
    src.getPages()[1]!.node.delete(PDFName.of('MediaBox'))
    const out = await applyPdfEdits(await src.save(), { pages: [{ source: 1, rotation: 0 }, { source: 0, rotation: 0 }], marks: [], form: {} })
    expect((await PDFDocument.load(out)).getPages().map(sizeOf)).toEqual([[321, 123], [100, 100]])
  })

  it('keeps a form value Helvetica cannot draw, asking the reader to draw it', async () => {
    const out = await applyPdfEdits(await fixture(), { pages: initialPages(3), marks: [], form: { name: 'Ωμέγα 漢字' } })
    const doc = await PDFDocument.load(out)
    expect(doc.getForm().getTextField('name').getText()).toBe('Ωμέγα 漢字')
    expect(doc.getForm().acroForm.dict.get(PDFName.of('NeedAppearances'))?.toString()).toBe('true')
  })

  it('draws a note whatever was typed (outside WinAnsi becomes ?)', async () => {
    const mark: PdfMark = { id: 't', kind: 'text', page: 0, color: '#000000', at: { x: 10, y: 50 }, angle: 0, size: 12, lines: ['naïve “quotes” € 漢'], width: 100 }
    const out = await applyPdfEdits(await fixture(), { pages: initialPages(3), marks: [mark], form: {} })
    expect((await PDFDocument.load(out)).getPageCount()).toBe(3)
  })

  it('every character toWinAnsi lets through is one Helvetica encodes', async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    let all = ''
    for (let cp = 0x20; cp < 0x2200; cp++) all += String.fromCodePoint(cp)
    const safe = toWinAnsi(all)
    expect(safe).toContain('€')
    expect(() => font.encodeText(safe)).not.toThrow()
    expect(() => font.widthOfTextAtSize(safe, 12)).not.toThrow()
  })

  it('refuses an encrypted or broken file with a typed error', async () => {
    const doc = await PDFDocument.create()
    doc.addPage()
    doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: 'Standard', V: 1, R: 2 })
    const encrypted = await doc.save()
    const edits: PdfEdits = { pages: [], marks: [], form: {} }
    await expect(applyPdfEdits(encrypted, edits)).rejects.toMatchObject({ name: 'PdfEditError', code: 'encrypted' })
    await expect(applyPdfEdits(new TextEncoder().encode('not a pdf'), edits)).rejects.toBeInstanceOf(PdfEditError)
    await expect(readPdfForm(encrypted)).rejects.toMatchObject({ code: 'encrypted' })
  })
})
