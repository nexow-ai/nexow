// Page operations for the PDF editor — reorder, rotate, delete — and the one function that
// writes every edit into the file: applyPdfEdits.
//
// The page model is a list of slots, one per page in its NEW order, each naming its source
// page (its index in the stored file) and the rotation added to it. Marks and form values
// are keyed by source page / field name, so none of them care about the order until save.
//
// Save works on the original document IN PLACE (pages removed and re-inserted) rather than
// copying pages into a fresh one: copyPages would drop the AcroForm, the outline and the
// document metadata, and a filled form would come back dead.

import type { PDFDocument, PDFFont, PDFPage } from 'pdf-lib'
import { HIGHLIGHT_OPACITY, hexToRgb, inkSvgPath, toWinAnsi, TEXT_LINE_HEIGHT, type PdfMark } from './pdfAnnotations'
import { fillPdfForm, loadPdfLib, type PdfFormValue } from './pdfForm'
import { normalizeRotation } from './pdfView'

export interface PageSlot {
  /** The page's index in the stored file. */
  source: number
  /** Clockwise degrees added to the page's own rotation (0/90/180/270). */
  rotation: number
}

export function initialPages(count: number): PageSlot[] {
  return Array.from({ length: Math.max(0, count) }, (_, source) => ({ source, rotation: 0 }))
}

export function movePage(pages: readonly PageSlot[], from: number, to: number): PageSlot[] {
  if (from === to || from < 0 || from >= pages.length) return pages as PageSlot[]
  const next = pages.slice()
  const [slot] = next.splice(from, 1)
  next.splice(Math.max(0, Math.min(next.length, to)), 0, slot!)
  return next
}

export function rotatePage(pages: readonly PageSlot[], index: number, delta: number): PageSlot[] {
  const slot = pages[index]
  if (!slot) return pages as PageSlot[]
  const next = pages.slice()
  next[index] = { ...slot, rotation: normalizeRotation(slot.rotation + delta) }
  return next
}

/** A document keeps at least one page: deleting the last is refused (same list back). */
export function deletePage(pages: readonly PageSlot[], index: number): PageSlot[] {
  if (pages.length <= 1 || !pages[index]) return pages as PageSlot[]
  return pages.filter((_, i) => i !== index)
}

/** Do `pages` differ from the stored file's own `count` pages? */
export function pagesChanged(pages: readonly PageSlot[], count: number): boolean {
  return pages.length !== count || pages.some((s, i) => s.source !== i || normalizeRotation(s.rotation) !== 0)
}

export interface PdfEdits {
  pages: PageSlot[]
  marks: PdfMark[]
  /** Changed form values only, by field name. */
  form: Record<string, PdfFormValue>
}

export function hasEdits(edits: PdfEdits, pageCount: number): boolean {
  return edits.marks.length > 0 || Object.keys(edits.form).length > 0 || pagesChanged(edits.pages, pageCount)
}

type PdfLib = typeof import('pdf-lib')

function drawMarks(lib: PdfLib, pages: PDFPage[], marks: readonly PdfMark[], font: PDFFont | null) {
  for (const m of marks) {
    const page = pages[m.page]
    if (!page) continue
    const [r, g, b] = hexToRgb(m.color)
    const color = lib.rgb(r, g, b)
    if (m.kind === 'highlight') {
      page.drawRectangle({
        x: m.rect.x,
        y: m.rect.y,
        width: m.rect.width,
        height: m.rect.height,
        color,
        opacity: HIGHLIGHT_OPACITY,
        blendMode: lib.BlendMode.Multiply
      })
    } else if (m.kind === 'ink') {
      if (!m.points.length) continue
      page.drawSvgPath(inkSvgPath(m.points), {
        x: 0,
        y: 0,
        borderColor: color,
        borderWidth: m.width,
        borderLineCap: lib.LineCapStyle.Round
      })
    } else if (font) {
      const lines = m.lines.map(toWinAnsi)
      if (!lines.some((l) => l.trim())) continue
      page.drawText(lines.join('\n'), {
        x: m.at.x,
        y: m.at.y,
        size: m.size,
        font,
        color,
        lineHeight: m.size * TEXT_LINE_HEIGHT,
        rotate: lib.degrees(m.angle)
      })
    }
  }
}

const INHERITED = ['MediaBox', 'CropBox', 'Rotate', 'Resources']

/** Rotate, reorder and delete pages of `doc` (whose pages were `original` before). */
function applyPageOps(lib: PdfLib, doc: PDFDocument, original: PDFPage[], pages: readonly PageSlot[]) {
  if (!pagesChanged(pages, original.length)) return
  for (const slot of pages) {
    const page = original[slot.source]
    if (!page || !normalizeRotation(slot.rotation)) continue
    page.setRotation(lib.degrees(normalizeRotation(page.getRotation().angle + slot.rotation)))
  }
  const kept = new Set(pages.map((s) => s.source))
  const sameOrder = pages.every((s, i) => i === 0 || s.source > pages[i - 1]!.source)
  if (sameOrder) {
    // Deletions only: each remaining page keeps its parent in the page tree.
    for (let i = original.length - 1; i >= 0; i--) if (!kept.has(i)) doc.removePage(i)
  } else {
    // Re-inserted pages can land under a different /Pages node; copy what they inherit onto
    // the page itself first so their size, rotation and fonts come along.
    for (const page of original) {
      for (const key of INHERITED) {
        const name = lib.PDFName.of(key)
        if (page.node.has(name)) continue
        const value = page.node.getInheritableAttribute(name)
        if (value) page.node.set(name, value)
      }
    }
    for (let i = original.length - 1; i >= 0; i--) doc.removePage(i)
    for (const slot of pages) {
      const page = original[slot.source]
      if (page) doc.addPage(page)
    }
  }
  dropOrphanFields(lib, doc, original.filter((_, i) => !kept.has(i)))
}

/** A form field whose every widget sat on a deleted page would otherwise linger in the
 *  form (and keep the deleted page alive in the file through its widget's /P). */
function dropOrphanFields(lib: PdfLib, doc: PDFDocument, deleted: PDFPage[]) {
  const acroForm = doc.catalog.getAcroForm()
  if (!acroForm || !deleted.length) return
  const gone = new Set(deleted.map((p) => p.ref.toString()))
  for (const [field] of acroForm.getAllFields()) {
    if (!(field instanceof lib.PDFAcroTerminal)) continue
    try {
      const widgets = field.getWidgets()
      if (widgets.length && widgets.every((w) => {
        const p = w.P()
        return !!p && gone.has(p.toString())
      })) acroForm.removeField(field)
    } catch {
      // A malformed field stays as it was.
    }
  }
}

/**
 * Write `edits` into the PDF `bytes`: fill the form, flatten the marks onto their pages,
 * then rotate / reorder / delete pages. Throws PdfEditError for an encrypted or unreadable
 * file.
 */
export async function applyPdfEdits(bytes: Uint8Array | ArrayBuffer, edits: PdfEdits): Promise<Uint8Array> {
  const { lib, doc } = await loadPdfLib(bytes)
  const original = doc.getPages()
  const filled = fillPdfForm(lib, doc, edits.form)
  const font = edits.marks.some((m) => m.kind === 'text') ? await doc.embedFont(lib.StandardFonts.Helvetica) : null
  drawMarks(lib, original, edits.marks, font)
  applyPageOps(lib, doc, original, edits.pages)
  try {
    return await doc.save()
  } catch (err) {
    if (!filled) throw err
    // A value the default font can't encode (Helvetica is WinAnsi) breaks regenerating the
    // field's appearance. Keep the value and let the reader draw it instead.
    doc.getForm().acroForm.dict.set(lib.PDFName.of('NeedAppearances'), lib.PDFBool.True)
    return await doc.save({ updateFieldAppearances: false })
  }
}
