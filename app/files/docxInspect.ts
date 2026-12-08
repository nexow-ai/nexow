// What the Word editor will lose, and what it can keep, before a .docx is edited.
//
// The editor works on mammoth's HTML of the document, which has no room for headers and
// footers, comments, tracked changes, text boxes, columns or direct formatting. Those are
// read straight from the package's XML here, so the save can warn about exactly what is
// in THIS file, and so the page size, margins and body font can be carried over into the
// saved copy (~/files/docxConvert's `baseline`).
//
// Pure: a tiny zip reader (central directory + DecompressionStream) instead of a zip
// library — only a handful of XML parts are ever read.

import type { DocxBaseline } from '~/files/docxConvert'
import { DOCX_STYLE_NAMES } from '~/files/docxConvert'

export type DocxLoss =
  | 'headersFooters'
  | 'comments'
  | 'trackedChanges'
  | 'textBoxes'
  | 'columns'
  | 'footnotes'
  | 'formatting'
  | 'images'

export interface DocxInspection {
  losses: DocxLoss[]
  baseline: DocxBaseline
}

/** Mammoth's style map for the editor: underline kept (mammoth drops it by default), and
 *  the converter's own quote/code styles read back as the blocks they came from. */
export const MAMMOTH_STYLE_MAP = [
  'u => u',
  `p[style-name='${DOCX_STYLE_NAMES.quote}'] => blockquote > p:fresh`,
  "p[style-name='Intense Quote'] => blockquote > p:fresh",
  `p[style-name='${DOCX_STYLE_NAMES.codeBlock}'] => pre:separator('\\n')`,
  `r[style-name='${DOCX_STYLE_NAMES.code}'] => code`,
  "p[style-name='Title'] => h1:fresh",
  "p[style-name='Subtitle'] => h2:fresh"
]

// ── Zip ───────────────────────────────────────────────────────────────────────────────

interface ZipEntry { method: number; compressed: number; offset: number }

/** The entries of a zip, by name, from its central directory. */
export function zipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries = new Map<string, ZipEntry>()
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) return entries
  const count = v.getUint16(eocd + 10, true)
  let p = v.getUint32(eocd + 16, true)
  const names = new TextDecoder()
  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break
    const nameLen = v.getUint16(p + 28, true)
    const skip = nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true)
    entries.set(names.decode(bytes.subarray(p + 46, p + 46 + nameLen)), {
      method: v.getUint16(p + 10, true),
      compressed: v.getUint32(p + 20, true),
      offset: v.getUint32(p + 42, true)
    })
    p += 46 + skip
  }
  return entries
}

/** One entry's bytes (stored or deflated), or null when it is missing or unreadable. */
export async function zipBytes(bytes: Uint8Array, entries: Map<string, ZipEntry>, name: string): Promise<Uint8Array | null> {
  const e = entries.get(name)
  if (!e) return null
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (e.offset + 30 > bytes.length || v.getUint32(e.offset, true) !== 0x04034b50) return null
  const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true)
  const data = bytes.subarray(start, start + e.compressed)
  try {
    if (e.method === 0) return data.slice()
    if (e.method !== 8) return null
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return null
  }
}

/** One entry's text (stored or deflated), or null when it is missing or unreadable. */
export async function zipText(bytes: Uint8Array, entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const data = await zipBytes(bytes, entries, name)
  return data ? new TextDecoder().decode(data) : null
}

// ── Inspection ────────────────────────────────────────────────────────────────────────

const VISIBLE_CONTENT = /<w:t(?:\s[^>]*)?>[^<]+<\/w:t>|<w:fldSimple\b|<w:instrText\b|<w:drawing\b|<w:pict\b/

function attr(tag: string | undefined, name: string): string | undefined {
  if (!tag) return undefined
  return new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]
}

function num(v: string | undefined): number | undefined {
  const n = v === undefined ? NaN : Number(v)
  return Number.isFinite(n) ? n : undefined
}

/** The parts of `document.xml` that mammoth can't carry into the editor. */
export function documentLosses(doc: string): DocxLoss[] {
  const out: DocxLoss[] = []
  if (/<w:(?:ins|del|moveFrom|moveTo)\b[^>]*w:author=/.test(doc)) out.push('trackedChanges')
  if (/<w:txbxContent\b|<wps:txbx\b|<v:textbox\b/.test(doc)) out.push('textBoxes')
  if (/<w:cols\b[^>]*\bw:num="(?:[2-9]|\d{2,})"/.test(doc)) out.push('columns')
  if (/<w:(?:footnoteReference|endnoteReference)\b/.test(doc)) out.push('footnotes')
  if (
    /<w:color\b[^>]*w:val="(?!auto|000000)[0-9A-Fa-f]{6}"/.test(doc)
    || /<w:jc\b[^>]*w:val="(?:center|right|end|both|distribute)"/.test(doc)
    || /<w:(?:highlight|sz)\b/.test(doc)
    // `w:hint` alone is Word's bookkeeping on plain text, not a chosen font.
    || /<w:rFonts\b[^>]*w:(?:ascii|hAnsi)=/.test(doc)
  ) out.push('formatting')
  return out
}

/** Images in mammoth's HTML that neither a browser nor docx can show (EMF/WMF/TIFF). */
export function hasUnsupportedImages(html: string): boolean {
  return /<img\b[^>]*src="data:image\/(?:x-)?(?:emf|wmf|tiff?)[;"]/i.test(html)
}

/** The body's page size and margins (its last, document-level, section). */
export function readPage(doc: string): DocxBaseline['page'] {
  const sects = doc.match(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)
  const sect = sects?.[sects.length - 1]
  const size = sect?.match(/<w:pgSz\b[^>]*>/)?.[0]
  const mar = sect?.match(/<w:pgMar\b[^>]*>/)?.[0]
  const width = num(attr(size, 'w:w'))
  const height = num(attr(size, 'w:h'))
  if (!width || !height) return undefined
  const m = (k: string, fallback: number) => Math.abs(num(attr(mar, k)) ?? fallback)
  return {
    width,
    height,
    landscape: attr(size, 'w:orient') === 'landscape' || undefined,
    margin: {
      top: m('w:top', 1440),
      right: m('w:right', 1440),
      bottom: m('w:bottom', 1440),
      left: m('w:left', 1440),
      header: num(attr(mar, 'w:header')),
      footer: num(attr(mar, 'w:footer'))
    }
  }
}

function fontOf(rPr: string | undefined, theme: string | null): string | undefined {
  const tag = rPr?.match(/<w:rFonts\b[^>]*>/)?.[0]
  const direct = attr(tag, 'w:ascii')
  if (direct) return direct
  const themed = attr(tag, 'w:asciiTheme')
  if (!themed || !theme) return undefined
  const block = theme.match(themed.startsWith('major') ? /<a:majorFont>[\s\S]*?<\/a:majorFont>/ : /<a:minorFont>[\s\S]*?<\/a:minorFont>/)?.[0]
  return attr(block?.match(/<a:latin\b[^>]*>/)?.[0], 'typeface') || undefined
}

/** Body font, size and paragraph spacing: the Normal style over the document defaults. */
export function readTypography(styles: string, theme: string | null): Omit<DocxBaseline, 'page'> {
  const defaults = styles.match(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/)?.[0]
  const rDefault = defaults?.match(/<w:rPrDefault>[\s\S]*?<\/w:rPrDefault>/)?.[0]
  const pDefault = defaults?.match(/<w:pPrDefault>[\s\S]*?<\/w:pPrDefault>/)?.[0]
  const normal = styles.match(/<w:style\b[^>]*w:styleId="Normal"[^>]*>[\s\S]*?<\/w:style>/)?.[0]
  const heading = styles.match(/<w:style\b[^>]*w:styleId="Heading1"[^>]*>[\s\S]*?<\/w:style>/)?.[0]
  const sizeOf = (s: string | undefined) => num(attr(s?.match(/<w:sz\b[^>]*>/)?.[0], 'w:val'))
  const spacingTag = (normal?.match(/<w:spacing\b[^>]*>/) ?? pDefault?.match(/<w:spacing\b[^>]*>/))?.[0]
  const lineRule = attr(spacingTag, 'w:lineRule')
  const font = fontOf(normal, theme) ?? fontOf(rDefault, theme)
  return {
    font,
    headingFont: fontOf(heading, theme) ?? font,
    size: sizeOf(normal) ?? sizeOf(rDefault),
    spacing: spacingTag
      ? {
          before: num(attr(spacingTag, 'w:before')),
          after: num(attr(spacingTag, 'w:after')),
          // Only "auto" line spacing (240ths of a line) carries over as-is.
          line: !lineRule || lineRule === 'auto' ? num(attr(spacingTag, 'w:line')) : undefined
        }
      : undefined
  }
}

/** Reads a .docx for the editor: what it will lose, and the page/typography to keep. */
export async function inspectDocx(buffer: ArrayBuffer | Uint8Array, html = ''): Promise<DocxInspection> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const entries = zipEntries(bytes)
  const read = (name: string) => zipText(bytes, entries, name)
  const losses = new Set<DocxLoss>()

  const doc = await read('word/document.xml')
  if (doc) for (const l of documentLosses(doc)) losses.add(l)

  for (const name of entries.keys()) {
    if (!/^word\/(header|footer)\d*\.xml$/.test(name)) continue
    const xml = await read(name)
    if (xml && VISIBLE_CONTENT.test(xml)) { losses.add('headersFooters'); break }
  }
  const comments = await read('word/comments.xml')
  if (comments && /<w:comment\b/.test(comments)) losses.add('comments')
  if (hasUnsupportedImages(html)) losses.add('images')

  const styles = await read('word/styles.xml')
  const theme = await read('word/theme/theme1.xml')
  const baseline: DocxBaseline = {
    page: doc ? readPage(doc) : undefined,
    ...(styles ? readTypography(styles, theme) : {})
  }
  const order: DocxLoss[] = ['headersFooters', 'comments', 'trackedChanges', 'textBoxes', 'columns', 'footnotes', 'images', 'formatting']
  return { losses: order.filter((l) => losses.has(l)), baseline }
}
