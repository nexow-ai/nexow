// The Word editor's Save: the editor's Tiptap JSON → a .docx file.
//
// The editor holds a simplified copy of the document (mammoth's HTML of it), so this writes
// what that copy can say — headings, marks, links, lists, quotes, code, tables, images —
// in the source's page size, margins and body font when `baseline` carries them
// (~/files/docxInspect reads them from the original). Quotes and code are written as named
// styles rather than direct formatting so the file reads back through mammoth (and into
// the editor again) without being flagged as "formatting that will be lost".
//
// Pure apart from the `docx` package, which loads on first use.

import type * as Docx from 'docx'

export interface TiptapMark { type: string; attrs?: Record<string, unknown> }
export interface TiptapNode {
  type?: string
  attrs?: Record<string, unknown>
  content?: TiptapNode[]
  marks?: TiptapMark[]
  text?: string
}

/** Twips (1/20 pt) for page sizes, margins and spacing; half-points for `size`. */
export interface DocxBaseline {
  page?: {
    width: number
    height: number
    landscape?: boolean
    margin: { top: number; right: number; bottom: number; left: number; header?: number; footer?: number }
  }
  font?: string
  headingFont?: string
  size?: number
  spacing?: { before?: number; after?: number; line?: number }
}

export interface PlacedImage { type: 'png' | 'jpg' | 'gif' | 'bmp'; data: Uint8Array; width: number; height: number }

export interface TiptapToDocxOptions {
  baseline?: DocxBaseline
  /** Images this module can't read itself (a remote URL, WebP, SVG): PNG/JPEG bytes and
   *  their pixel size, or null to leave the image out. */
  resolveImage?: (src: string) => Promise<PlacedImage | null>
}

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** The names the converter's own styles go by, so the mammoth style map can read them back. */
export const DOCX_STYLE_NAMES = { quote: 'Quote', codeBlock: 'Code Block', code: 'Code' } as const

// docx's own defaults (A4, 1" margins) when the source's are unknown.
const DEFAULT_PAGE_TWIPS = 11906
const DEFAULT_MARGIN_TWIPS = 1440
const LIST_INDENT = 720
const QUOTE_INDENT = 567
const BULLETS = ['•', '◦', '▪']

// ── Images ────────────────────────────────────────────────────────────────────────────

/** The bytes of a base64 `data:` URI, or null for anything else. */
export function decodeDataUri(src: string): { mime: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]*)(;[^,]*)?,(.*)$/s.exec(src)
  if (!m) return null
  const mime = (m[1] || 'text/plain').toLowerCase()
  try {
    if ((m[2] ?? '').includes(';base64')) {
      const bin = atob(m[3]!.replace(/\s+/g, ''))
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return { mime, bytes }
    }
    return { mime, bytes: new TextEncoder().encode(decodeURIComponent(m[3]!)) }
  } catch {
    return null
  }
}

/** Format and pixel size of a PNG, JPEG, GIF or BMP, read from its header. */
export function sniffImage(b: Uint8Array): Omit<PlacedImage, 'data'> | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { type: 'png', width: v.getUint32(16), height: v.getUint32(20) }
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { type: 'gif', width: v.getUint16(6, true), height: v.getUint16(8, true) }
  }
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) {
    return { type: 'bmp', width: Math.abs(v.getInt32(18, true)), height: Math.abs(v.getInt32(22, true)) }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // Walk the segments to the frame header (SOF0–SOF15, minus DHT/JPG/DAC).
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue }
      const marker = b[i + 1]!
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
      const len = v.getUint16(i + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'jpg', width: v.getUint16(i + 7), height: v.getUint16(i + 5) }
      }
      i += 2 + len
    }
    return null
  }
  return null
}

/** A `data:` image docx can embed as it is, or null (another format, or not a data URI). */
export function placedFromDataUri(src: string): PlacedImage | null {
  const decoded = decodeDataUri(src)
  if (!decoded) return null
  const info = sniffImage(decoded.bytes)
  return info && info.width > 0 && info.height > 0 ? { ...info, data: decoded.bytes } : null
}

/** The image's size in the document: its own (or the editor's) size, no wider than the text. */
export function fitImageSize(
  img: { width: number; height: number },
  attrs: { width?: unknown; height?: unknown },
  maxWidth: number
): { width: number; height: number } {
  const aw = Number(attrs.width)
  const ah = Number(attrs.height)
  let w = aw > 0 ? aw : img.width
  let h = ah > 0 ? ah : (aw > 0 ? img.height * aw / img.width : img.height)
  if (w > maxWidth) {
    h = h * maxWidth / w
    w = maxWidth
  }
  return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) }
}

// ── Converter ─────────────────────────────────────────────────────────────────────────

type D = typeof Docx
type Block = Docx.Paragraph | Docx.Table
type Inline = Docx.ParagraphChild
interface ListEnv { kind: 'bullet' | 'ordered'; reference: string; level: number; instance: number }
interface Env { list?: ListEnv; /** The next paragraph takes the list item's number. */ number?: boolean; quote: number }

const LIST_TYPES = new Set(['bulletList', 'orderedList'])
const INLINE_TYPES = new Set(['text', 'hardBreak', 'image', 'mention', 'emoji'])
const SAFE_LINK = /^(https?:|mailto:|tel:)/i

function hasMark(marks: TiptapMark[] | undefined, type: string): boolean {
  return !!marks?.some((m) => m.type === type)
}

function linkOf(marks: TiptapMark[] | undefined): string | null {
  const href = marks?.find((m) => m.type === 'link')?.attrs?.href
  return typeof href === 'string' && SAFE_LINK.test(href.trim()) ? href.trim() : null
}

function plainText(n: TiptapNode): string {
  if (typeof n.text === 'string') return n.text
  if (n.type === 'hardBreak') return '\n'
  const label = n.attrs?.label ?? n.attrs?.id
  if (typeof label === 'string' && !n.content) return label
  return (n.content ?? []).map(plainText).join('')
}

function span(v: unknown): number {
  const n = Math.floor(Number(v))
  return n > 1 ? n : 1
}

class Converter {
  private readonly numbering = new Map<string, Docx.INumberingOptions['config'][number]>()
  private instances = 0
  readonly contentTwips: number

  constructor(private readonly d: D, private readonly opts: TiptapToDocxOptions) {
    const p = opts.baseline?.page
    this.contentTwips = p
      ? Math.max(1440, p.width - p.margin.left - p.margin.right)
      : DEFAULT_PAGE_TWIPS - 2 * DEFAULT_MARGIN_TWIPS
  }

  numberingConfig() {
    return [...this.numbering.values()]
  }

  async blocks(nodes: TiptapNode[] | undefined, env: Env): Promise<Block[]> {
    const d = this.d
    const out: Block[] = []
    let e = env
    for (const n of nodes ?? []) {
      const before = out.length
      switch (n.type) {
        case 'paragraph':
          out.push(new d.Paragraph({ children: await this.inlines(n.content), ...this.paragraphProps(e) }))
          break
        case 'heading': {
          const level = Math.min(6, Math.max(1, Math.floor(Number(n.attrs?.level) || 1)))
          const heading = d.HeadingLevel[`HEADING_${level}` as keyof typeof d.HeadingLevel]
          out.push(new d.Paragraph({ children: await this.inlines(n.content), heading, ...this.paragraphProps(e, true) }))
          break
        }
        case 'blockquote':
          out.push(...await this.blocks(n.content, { ...e, quote: e.quote + 1 }))
          break
        case 'bulletList':
        case 'orderedList':
          out.push(...await this.list(n, e))
          break
        case 'codeBlock':
          out.push(...this.codeBlock(n, e))
          break
        case 'horizontalRule':
          out.push(new d.Paragraph({ thematicBreak: true }))
          break
        case 'table': {
          const table = await this.table(n)
          if (table) out.push(table)
          break
        }
        case 'image': {
          const img = await this.image(n)
          if (img) out.push(new d.Paragraph({ children: [img], ...this.paragraphProps(e) }))
          break
        }
        default:
          if (n.content?.length) {
            if (n.content.every((c) => INLINE_TYPES.has(c.type ?? ''))) {
              out.push(new d.Paragraph({ children: await this.inlines(n.content), ...this.paragraphProps(e) }))
            } else {
              out.push(...await this.blocks(n.content, e))
            }
          } else if (n.type && INLINE_TYPES.has(n.type)) {
            out.push(new d.Paragraph({ children: await this.inlines([n]), ...this.paragraphProps(e) }))
          }
      }
      // Only a list item's first paragraph carries its number; the rest are indented under it.
      if (e.number && out.length > before) e = { ...e, number: false }
    }
    return out
  }

  private paragraphProps(env: Env, heading = false): Partial<Docx.IParagraphOptions> {
    const l = env.list
    if (l) {
      return env.number
        ? { numbering: { reference: l.reference, level: l.level, instance: l.instance } }
        : { indent: { left: LIST_INDENT * (l.level + 1) } }
    }
    if (env.quote > 0) {
      const indent = env.quote > 1 || heading ? { indent: { left: QUOTE_INDENT * env.quote } } : {}
      return heading ? indent : { style: 'Quote', ...indent }
    }
    return {}
  }

  private async list(n: TiptapNode, env: Env): Promise<Block[]> {
    const kind = n.type === 'orderedList' ? 'ordered' : 'bullet'
    const parent = env.list
    const level = parent ? Math.min(8, parent.level + 1) : 0
    const start = kind === 'ordered' ? Math.max(1, Math.floor(Number(n.attrs?.start) || 1)) : 1
    const reference = this.reference(kind, level, start)
    // A list nested in one of its own kind continues its numbering (Word restarts the
    // deeper level after each item above it); anything else is a list of its own.
    const instance = parent && parent.reference === reference ? parent.instance : ++this.instances
    const list: ListEnv = { kind, reference, level, instance }
    const out: Block[] = []
    for (const item of n.content ?? []) {
      if (LIST_TYPES.has(item.type ?? '')) {
        out.push(...await this.list(item, { ...env, list, number: false }))
        continue
      }
      out.push(...await this.blocks(item.content, { ...env, list, number: true }))
    }
    return out
  }

  private reference(kind: 'bullet' | 'ordered', level: number, start: number): string {
    const reference = start === 1 ? `nx-${kind}` : `nx-${kind}-${level}-${start}`
    if (!this.numbering.has(reference)) {
      const { LevelFormat, AlignmentType } = this.d
      const formats = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN]
      this.numbering.set(reference, {
        reference,
        levels: Array.from({ length: 9 }, (_, l) => ({
          level: l,
          format: kind === 'bullet' ? LevelFormat.BULLET : formats[l % 3],
          text: kind === 'bullet' ? BULLETS[l % 3] : `%${l + 1}.`,
          start: l === level ? start : 1,
          alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: LIST_INDENT * (l + 1), hanging: 360 } } }
        }))
      })
    }
    return reference
  }

  // One paragraph per line: mammoth's `pre:separator('\n')` joins them back into one block.
  private codeBlock(n: TiptapNode, env: Env): Docx.Paragraph[] {
    const d = this.d
    const indent = env.list ? { indent: { left: LIST_INDENT * (env.list.level + 1) } } : {}
    return (n.content ?? []).map(plainText).join('').split('\n').map((line) =>
      new d.Paragraph({ style: 'CodeBlock', children: [new d.TextRun({ children: this.tabbed(line) })], ...indent }))
  }

  private tabbed(text: string): (string | Docx.Tab)[] {
    const parts = text.split('\t')
    const out: (string | Docx.Tab)[] = []
    parts.forEach((p, i) => {
      if (i) out.push(new this.d.Tab())
      if (p) out.push(p)
    })
    return out
  }

  private textRun(text: string, marks: TiptapMark[] | undefined, link: boolean): Docx.TextRun {
    const code = hasMark(marks, 'code')
    return new this.d.TextRun({
      children: this.tabbed(text),
      bold: hasMark(marks, 'bold') || undefined,
      italics: hasMark(marks, 'italic') || undefined,
      underline: hasMark(marks, 'underline') ? {} : undefined,
      strike: hasMark(marks, 'strike') || undefined,
      superScript: hasMark(marks, 'superscript') || undefined,
      subScript: hasMark(marks, 'subscript') || undefined,
      style: code ? 'CodeChar' : link ? 'Hyperlink' : undefined
    })
  }

  async inlines(nodes: TiptapNode[] | undefined): Promise<Inline[]> {
    const d = this.d
    const out: Inline[] = []
    let link: { href: string; runs: Docx.TextRun[] } | null = null
    const flush = () => {
      if (link) out.push(new d.ExternalHyperlink({ link: link.href, children: link.runs }))
      link = null
    }
    for (const n of nodes ?? []) {
      if (n.type === 'text' || n.type === 'hardBreak') {
        const href = linkOf(n.marks)
        const run = n.type === 'hardBreak' ? new d.TextRun({ break: 1 }) : this.textRun(n.text ?? '', n.marks, !!href)
        if (href) {
          if (link && link.href !== href) flush()
          link ??= { href, runs: [] }
          link.runs.push(run)
        } else if (n.type === 'hardBreak' && link) {
          link.runs.push(run)
        } else {
          flush()
          out.push(run)
        }
        continue
      }
      flush()
      if (n.type === 'image') {
        const img = await this.image(n)
        if (img) out.push(img)
      } else {
        const text = plainText(n)
        if (text) out.push(this.textRun(text, n.marks, false))
      }
    }
    flush()
    return out
  }

  private async image(n: TiptapNode): Promise<Docx.ImageRun | null> {
    const src = typeof n.attrs?.src === 'string' ? n.attrs.src : ''
    if (!src) return null
    let img = placedFromDataUri(src)
    if (!img && this.opts.resolveImage) img = await this.opts.resolveImage(src).catch(() => null)
    if (!img) return null
    const size = fitImageSize(img, n.attrs ?? {}, Math.floor(this.contentTwips / 15))
    const alt = typeof n.attrs?.alt === 'string' ? n.attrs.alt : ''
    const title = typeof n.attrs?.title === 'string' ? n.attrs.title : ''
    return new this.d.ImageRun({
      type: img.type,
      data: img.data,
      transformation: size,
      altText: { name: alt || 'Image', description: alt, title }
    })
  }

  private async table(n: TiptapNode): Promise<Docx.Table | null> {
    const d = this.d
    const rows = (n.content ?? []).filter((r) => r.type === 'tableRow' && r.content?.length)
    if (!rows.length) return null
    const cols = Math.max(1, ...rows.map((r) => (r.content ?? []).reduce((s, c) => s + span(c.attrs?.colspan), 0)))
    const columnWidths = Array.from({ length: cols }, () => Math.floor(this.contentTwips / cols))
    const tableRows: Docx.TableRow[] = []
    let header = true
    for (const r of rows) {
      const cells: Docx.TableCell[] = []
      for (const c of r.content ?? []) {
        const children = await this.blocks(c.content, { quote: 0 })
        // Word needs every cell to end in a paragraph.
        if (!children.length || children[children.length - 1] instanceof d.Table) children.push(new d.Paragraph({}))
        const colSpan = span(c.attrs?.colspan)
        const rowSpan = span(c.attrs?.rowspan)
        cells.push(new d.TableCell({
          children,
          columnSpan: colSpan > 1 ? colSpan : undefined,
          rowSpan: rowSpan > 1 ? rowSpan : undefined
        }))
      }
      header &&= (r.content ?? []).every((c) => c.type === 'tableHeader')
      tableRows.push(new d.TableRow({ children: cells, tableHeader: header || undefined }))
    }
    return new d.Table({
      rows: tableRows,
      columnWidths,
      width: { size: columnWidths.reduce((a, b) => a + b, 0), type: d.WidthType.DXA }
    })
  }
}

function documentStyles(d: D, base: DocxBaseline | undefined): Docx.IStylesOptions {
  const font = base?.font ?? 'Calibri'
  const headingFont = base?.headingFont ?? font
  const size = base?.size ?? 22
  const heading = (pt: number, before: number, extra: Docx.IRunStylePropertiesOptions = {}) => ({
    run: { font: headingFont, size: pt, bold: true, color: '1F3864', ...extra },
    paragraph: { spacing: { before, after: 120 }, keepNext: true }
  })
  return {
    default: {
      document: {
        run: { font, size },
        paragraph: { spacing: { before: base?.spacing?.before, after: base?.spacing?.after ?? 160, line: base?.spacing?.line ?? 259 } }
      },
      heading1: heading(32, 360),
      heading2: heading(26, 240),
      heading3: heading(24, 240),
      heading4: heading(size, 200, { italics: true }),
      heading5: heading(size, 200),
      heading6: heading(size, 200, { bold: false })
    },
    paragraphStyles: [
      {
        id: 'Quote',
        name: DOCX_STYLE_NAMES.quote,
        basedOn: 'Normal',
        next: 'Normal',
        quickFormat: true,
        paragraph: {
          indent: { left: QUOTE_INDENT },
          border: { left: { style: d.BorderStyle.SINGLE, size: 18, color: 'BFBFBF', space: 12 } }
        },
        run: { italics: true, color: '404040' }
      },
      {
        id: 'CodeBlock',
        name: DOCX_STYLE_NAMES.codeBlock,
        basedOn: 'Normal',
        next: 'Normal',
        paragraph: { spacing: { line: 240 }, shading: { type: d.ShadingType.CLEAR, color: 'auto', fill: 'F2F2F2' } },
        run: { font: 'Consolas', size: Math.max(16, size - 2) }
      }
    ],
    characterStyles: [
      {
        id: 'CodeChar',
        name: DOCX_STYLE_NAMES.code,
        basedOn: 'DefaultParagraphFont',
        run: { font: 'Consolas', shading: { type: d.ShadingType.CLEAR, color: 'auto', fill: 'F2F2F2' } }
      }
    ]
  }
}

/** Builds the docx `Document` (exported for tests that need the model, not the bytes). */
export async function buildDocxDocument(json: TiptapNode, options: TiptapToDocxOptions = {}): Promise<Docx.Document> {
  const d = await import('docx')
  const conv = new Converter(d, options)
  const children = await conv.blocks(json.type === 'doc' ? json.content : [json], { quote: 0 })
  if (!children.length) children.push(new d.Paragraph({}))
  const p = options.baseline?.page
  const numbering = conv.numberingConfig()
  return new d.Document({
    styles: documentStyles(d, options.baseline),
    ...(numbering.length ? { numbering: { config: numbering } } : {}),
    sections: [{
      properties: p
        ? {
            page: {
              // docx swaps a landscape page's sides itself, so it is given them portrait-wise.
              size: p.landscape
                ? { width: p.height, height: p.width, orientation: d.PageOrientation.LANDSCAPE }
                : { width: p.width, height: p.height },
              margin: p.margin
            }
          }
        : {},
      children
    }]
  })
}

/** The editor's document as a .docx file. */
export async function tiptapToDocx(json: TiptapNode, options: TiptapToDocxOptions = {}): Promise<Blob> {
  const { Packer } = await import('docx')
  const blob = await Packer.toBlob(await buildDocxDocument(json, options))
  return blob.type === DOCX_MIME ? blob : new Blob([blob], { type: DOCX_MIME })
}
