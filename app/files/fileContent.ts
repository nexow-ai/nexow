// What a File widget tells the widgets wired to it: the file's data as plain JSON — a
// workbook's rows, a document's or a PDF's text. The sandbox can't parse an .xlsx or a PDF,
// so ctx.files.content asks the host, which already ships the parsers its viewers use; the
// File widget emits the result on its `file` topic (~/utils/dashboard/fileWidget).
//
// Capped, so a huge workbook doesn't flood the bus; `truncated` says when it was.
import type { AssetPointer } from '~/widgets/assets'

const MAX_TEXT = 100_000
const MAX_ROWS = 2_000

export type CellValue = string | number | boolean | null

export interface FileContent {
  name: string
  kind: AssetPointer['kind']
  mime: string
  size: number
  /** Word / PDF / text / slides: the plain text. */
  text?: string
  /** PDF: the page count; a deck: the slide count. */
  pages?: number
  /** Excel / CSV: each sheet as rows of cell values (the first row is usually the header). */
  sheets?: { name: string; rows: CellValue[][] }[]
  truncated?: boolean
}

function withText(base: FileContent, text: string): FileContent {
  return text.length > MAX_TEXT ? { ...base, text: text.slice(0, MAX_TEXT), truncated: true } : { ...base, text }
}

export async function fileContent(p: Pick<AssetPointer, 'name' | 'kind' | 'ext' | 'mime' | 'size'>, bytes: ArrayBuffer): Promise<FileContent> {
  const base: FileContent = { name: p.name, kind: p.kind, mime: p.mime, size: p.size }

  if (p.kind === 'excel') {
    const XLSX = await import('xlsx')
    const book = p.ext === 'csv'
      ? XLSX.read(new TextDecoder().decode(bytes), { type: 'string' })
      : XLSX.read(bytes)
    let truncated = false
    const sheets = book.SheetNames.map((name) => {
      const rows = XLSX.utils.sheet_to_json<CellValue[]>(book.Sheets[name]!, { header: 1, defval: null, blankrows: false })
      if (rows.length > MAX_ROWS) truncated = true
      return { name, rows: rows.slice(0, MAX_ROWS) }
    })
    return truncated ? { ...base, sheets, truncated } : { ...base, sheets }
  }

  if (p.kind === 'word' && p.ext === 'docx') {
    const mammoth = await import('mammoth')
    const { value } = await mammoth.extractRawText({ arrayBuffer: bytes })
    return withText(base, value.trim())
  }

  if (p.kind === 'word') {
    const { docText } = await import('./docText')
    return withText(base, await docText(bytes))
  }

  if (p.kind === 'slides') {
    const { readPptx, slidesText } = await import('./pptxSlides')
    const slides = await readPptx(bytes)
    return { ...withText(base, slidesText(slides)), pages: slides.length }
  }

  if (p.kind === 'text') return withText(base, new TextDecoder().decode(bytes))

  if (p.kind === 'pdf') {
    const { openPdf } = await import('./pdfRender')
    const { task, doc } = await openPdf(bytes)
    try {
      const parts: string[] = []
      let length = 0
      for (let i = 1; i <= doc.numPages && length < MAX_TEXT; i++) {
        const { items } = await (await doc.getPage(i)).getTextContent()
        const page = items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join('').trim()
        parts.push(page)
        length += page.length
      }
      return { ...withText(base, parts.join('\n\n')), pages: doc.numPages }
    } finally {
      void task.destroy()
    }
  }

  // Image / video / audio: what it is, not its bytes.
  return base
}
