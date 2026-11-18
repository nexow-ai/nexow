// The Copilot's `add_content` tool: put real CONTENT on the canvas without the AI widget
// builder — a spreadsheet, a Word document, a downloaded image / video / PDF, a note's
// picture, a website. Instant, free, and the result is an ordinary file the user can open
// and edit by hand (the Sheet / Word / PDF viewers), not generated code.
//
// Same shape as copilotAppTools: a static tool definition plus an executor over INJECTED
// deps (`ContentDeps`), so every rule here — limits, what a request must name, how a
// spreadsheet or document is built — is unit-testable with fakes. The deps do the I/O
// (store bytes, download, upload, place a widget); useCopilotAppDeps implements them.
//
// Text from the web (a downloaded file's NAME, a page title) reaches the model only as
// data in a result line; nothing here follows instructions found in it.

import type { ToolDef, ToolResult } from './copilotAgentLoop'
import { resolveWidget, strArg, type AppTree } from './appActions'
import { planElementOps, type ElementsPlan } from './canvasElements'
import type { BoardElement } from '~/utils/dashboard/boardElement'
import { buildBook, writeXlsx } from '~/files/sheetBuild'
import { markdownImageSrcs, markdownToTiptap, MAX_MARKDOWN_CHARS } from '~/files/markdownToTiptap'
import { parseCellName } from '~/files/sheetAddress'
import { SheetBook, parseInput, type SheetCell } from '~/files/sheetModel'

export const CONTENT_OPS = ['sheet', 'sheet_edit', 'doc', 'media', 'site'] as const
export type ContentOp = (typeof CONTENT_OPS)[number]

/** Images a document may embed (docx writes PNG / JPEG / GIF / BMP as they are). */
const DOC_IMAGE_EXTS = new Set(['png', 'jpg', 'gif', 'bmp'])
const MAX_DOC_IMAGES = 6
const MAX_DOC_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_EDIT_CELLS = 400
const MAX_EDIT_APPEND_ROWS = 200

export interface DownloadedFile {
  blob: Blob
  /** A safe file name with its real extension ("report.pdf"). */
  name: string
  ext: string
  kind: string
}

/** I/O the tool needs from the live app. */
export interface ContentDeps {
  /** Store a file and show it as a File widget on the active screen. null = the screen is locked. */
  addFile: (blob: Blob, name: string) => Promise<{ widgetId: string | null, title: string } | null>
  /** Download a public https URL (server route, SSRF-guarded) and return it with its true format. */
  download: (url: string) => Promise<DownloadedFile>
  /** Upload an image or clip and return the public https URL a board element / note can show. */
  publish: (blob: Blob, name: string) => Promise<string>
  /** Open a website widget on the active screen; returns its widget id. */
  addSite: (url: string, title?: string) => Promise<string | null>
  /** Whether this account may show web pages in widgets (Lite and up). Unknown = assume yes. */
  webEmbedAllowed?: () => boolean
  /** The spreadsheet file inside a File widget, or null when the widget holds none. */
  readSheet: (widgetId: string) => Promise<{ bytes: ArrayBuffer, name: string, path: string, ext: string } | null>
  /** Replace that file with new bytes (a new widget version). Returns an error line, or null. */
  replaceFile: (widgetId: string, path: string, blob: Blob, name: string) => Promise<string | null>
}

/** What the executor reads from the rest of CopilotAppDeps. */
export interface ContentHost {
  content: ContentDeps
  tree: () => AppTree
  elements: {
    list: () => BoardElement[]
    canvas: () => { w: number, h: number }
    apply: (plan: ElementsPlan) => { ids: string[], updated: number, removed: number } | null
  }
}

// ───────────────────────────── definition ──────────────────────────────

export function contentToolDef(): ToolDef {
  return {
    name: 'add_content',
    description: 'Put real content on the canvas WITHOUT building a widget: instant, free, and editable by hand afterwards. Ops: sheet {title, sheets:[{name, rows:[[cell,…],…], widths?}]} makes a spreadsheet (.xlsx) — cell text is typed like in the editor: 42, 12%, 2026-01-31, TRUE, =SUM(B2:B9), a leading \' forces text; sheet_edit {widget, sheet?, cells?:[{at:"B3", value}], append_rows?:[[…]]} changes an existing sheet; doc {title, markdown} makes a Word document (.docx) from markdown — headings, lists, tables, quotes, code, **bold**, *italic*, links, and ![alt](https://…) images, which are downloaded and embedded; media {url, as?, note?, title?} downloads a public image / video / PDF — images and videos become a board element (as:"element", default) or a File widget (as:"widget"), PDFs and audio are File widgets, and note:<id> puts the picture or clip INTO that sticky note; site {url, title?} opens a website widget. Use this — never create_widget — for static sheets, documents, images, videos, PDFs and pages. Find image / video / PDF URLs with web_search first; only https URLs to public files work, and a URL that is not actually an image, video or PDF is refused.',
    input_schema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: [...CONTENT_OPS] },
        title: { type: 'string', description: 'Name of the new sheet / document / widget.' },
        sheets: {
          type: 'array',
          description: 'For op "sheet": one entry per tab.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              rows: { type: 'array', items: { type: 'array', items: {} }, description: 'Rows of cells; the first row is usually the header.' },
              widths: { type: 'array', items: { type: 'number' }, description: 'Column widths in characters.' }
            },
            required: ['name', 'rows']
          }
        },
        widget: { type: 'string', description: 'sheet_edit: the File widget holding the sheet (id or title).' },
        sheet: { type: 'string', description: 'sheet_edit: which tab (name); default the first.' },
        cells: {
          type: 'array',
          description: 'sheet_edit: cells to set; an empty value clears one.',
          items: { type: 'object', properties: { at: { type: 'string' }, value: {} }, required: ['at'] }
        },
        append_rows: { type: 'array', items: { type: 'array', items: {} }, description: 'sheet_edit: rows added below the last used row.' },
        markdown: { type: 'string', description: 'For op "doc".' },
        url: { type: 'string', description: 'media / site: an https URL.' },
        as: { type: 'string', enum: ['element', 'widget'], description: 'media: where an image or video goes. Default "element" (a light board element).' },
        note: { type: 'string', description: 'media: id of a sticky note (from canvas_elements op "list" / app_state) to put the picture or clip into.' }
      },
      required: ['op']
    }
  }
}

// ───────────────────────────── helpers ──────────────────────────────

function fileBase(title: string | undefined, fallback: string): string {
  const t = (title ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  return t || fallback
}

function httpsUrl(raw: string | undefined, what: string): string {
  if (!raw) throw new Error(`${what} needs a url.`)
  let u: URL
  try { u = new URL(raw) } catch { throw new Error(`"${raw.slice(0, 80)}" is not a valid URL.`) }
  if (u.protocol !== 'https:') throw new Error('Only https URLs can be used.')
  return u.toString()
}

export function bytesToDataUri(bytes: Uint8Array, mime: string): string {
  let bin = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode(...bytes.subarray(i, i + step))
  return `data:${mime};base64,${btoa(bin)}`
}

const DOC_IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp' }

async function loadXlsx(): Promise<typeof import('xlsx')> {
  const mod = await import('xlsx')
  return 'read' in mod ? mod : (mod as unknown as { default: typeof import('xlsx') }).default
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

// ───────────────────────────── executor ──────────────────────────────

export function makeContentExecutor(host: ContentHost) {
  const { content } = host

  async function sheet(input: Record<string, unknown>): Promise<ToolResult> {
    const built = buildBook(input.sheets)
    if (!built.sheets.length) throw new Error(built.warnings[0] ?? 'sheet needs sheets: [{name, rows}].')
    const xlsx = await loadXlsx()
    const title = fileBase(strArg(input, 'title', 80), built.sheets[0]!.name)
    const placed = await content.addFile(writeXlsx(xlsx, built), `${title}.xlsx`)
    if (!placed) throw new Error('This screen is locked, so nothing can be added to it. Unlock it first.')
    const cells = built.sheets.reduce((n, s) => n + s.cells.reduce((m, r) => m + (r?.filter(Boolean).length ?? 0), 0), 0)
    return {
      content: [
        `Added the spreadsheet "${placed.title}" (${plural(built.sheets.length, 'sheet')}, ${plural(cells, 'cell')})${placed.widgetId ? ` as widget ${placed.widgetId}` : ''}. It opens in the sheet editor and the user can edit it.`,
        ...built.warnings.slice(0, 6).map((w) => `Warning: ${w}`)
      ].join('\n'),
      meta: { widgetId: placed.widgetId, cells }
    }
  }

  async function sheetEdit(input: Record<string, unknown>): Promise<ToolResult> {
    const ref = strArg(input, 'widget', 120)
    if (!ref) throw new Error('sheet_edit needs widget: the File widget that holds the sheet.')
    const r = resolveWidget(ref, host.tree())
    if (!r.ok) throw new Error(r.error)
    const id = r.value.widget.id
    const file = await content.readSheet(id)
    if (!file) throw new Error(`"${r.value.widget.title}" does not hold a spreadsheet file.`)
    if (file.ext !== 'xlsx' && file.ext !== 'csv') throw new Error(`Only .xlsx and .csv sheets can be edited (this is .${file.ext}).`)

    const xlsx = await loadXlsx()
    const book = SheetBook.fromWorkbook(xlsx.read(file.bytes, { type: 'array' }), { csv: file.ext === 'csv' })
    const wanted = strArg(input, 'sheet', 40)?.toLowerCase()
    const s = wanted ? book.sheets.findIndex((x) => x.name.toLowerCase() === wanted) : 0
    if (s < 0) throw new Error(`No sheet named "${strArg(input, 'sheet', 40)}". Sheets: ${book.sheets.map((x) => x.name).join(', ')}.`)

    const warnings: string[] = []
    const edits: Array<{ r: number, c: number, cell: SheetCell | undefined }> = []
    const put = (row: number, col: number, value: unknown, where: string) => {
      const text = value === null || value === undefined ? '' : typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value).slice(0, 2000)
      const p = parseInput(text)
      if ('error' in p) { warnings.push(`${where}: ${p.error}; kept as text.`); edits.push({ r: row, c: col, cell: { t: 's', v: text } }); return }
      edits.push({ r: row, c: col, cell: p.cell })
    }
    for (const c of (Array.isArray(input.cells) ? input.cells : []).slice(0, MAX_EDIT_CELLS)) {
      const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>
      const at = typeof o.at === 'string' ? parseCellName(o.at.trim().toUpperCase()) : null
      if (!at) { warnings.push(`Skipped "${String(o.at)}": not a cell like B3.`); continue }
      put(at.r, at.c, o.value, String(o.at))
    }
    let row = book.extent(s).rows
    for (const rowIn of (Array.isArray(input.append_rows) ? input.append_rows : []).slice(0, MAX_EDIT_APPEND_ROWS)) {
      ;(Array.isArray(rowIn) ? rowIn : [rowIn]).slice(0, 60).forEach((v, c) => put(row, c, v, `row ${row + 1}`))
      row++
    }
    if (!edits.length) throw new Error('sheet_edit needs cells:[{at, value}] and/or append_rows:[[…]].')
    book.setCells(s, edits)

    const out = book.toWorkbook(xlsx.utils)
    const bytes = file.ext === 'csv'
      ? xlsx.write(out, { type: 'array', bookType: 'csv', sheet: book.sheets[s]!.name }) as ArrayBuffer
      : xlsx.write(out, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
    const mime = file.ext === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    const err = await content.replaceFile(id, file.path, new Blob([bytes], { type: mime }), file.name)
    if (err) throw new Error(err)
    return {
      content: [`Updated "${r.value.widget.title}": ${plural(edits.length, 'cell')} written on "${book.sheets[s]!.name}". It is a new version, so undo / the version rail can bring the old one back.`, ...warnings.slice(0, 6).map((w) => `Warning: ${w}`)].join('\n'),
      meta: { widgetId: id, cells: edits.length }
    }
  }

  async function doc(input: Record<string, unknown>): Promise<ToolResult> {
    const markdown = typeof input.markdown === 'string' ? input.markdown : ''
    if (!markdown.trim()) throw new Error('doc needs markdown: the text of the document.')
    const warnings: string[] = []
    // Images the markdown names: downloaded here (the server route guards the fetch) and
    // embedded as data. Anything docx can't write as-is, or too big, is left out.
    const images: Record<string, string> = {}
    const srcs = markdownImageSrcs(markdown).filter((s) => /^https:\/\//i.test(s))
    for (const src of srcs.slice(0, MAX_DOC_IMAGES)) {
      try {
        const f = await content.download(src)
        if (!DOC_IMAGE_EXTS.has(f.ext)) { warnings.push(`Image ${src.slice(0, 60)} is .${f.ext}; documents embed PNG, JPEG, GIF or BMP, so it was left out.`); continue }
        if (f.blob.size > MAX_DOC_IMAGE_BYTES) { warnings.push(`Image ${src.slice(0, 60)} is over ${MAX_DOC_IMAGE_BYTES / 1024 / 1024} MB; left out.`); continue }
        images[src] = bytesToDataUri(new Uint8Array(await f.blob.arrayBuffer()), DOC_IMAGE_MIME[f.ext]!)
      } catch (err) {
        warnings.push(`Image ${src.slice(0, 60)} could not be downloaded (${err instanceof Error ? err.message : 'failed'}); left out.`)
      }
    }
    if (srcs.length > MAX_DOC_IMAGES) warnings.push(`Only the first ${MAX_DOC_IMAGES} images were embedded.`)
    const { json, skippedImages, truncated } = markdownToTiptap(markdown, { images })
    const unresolved = skippedImages.filter((s) => !(s in images) && !warnings.some((w) => w.includes(s.slice(0, 60))))
    if (unresolved.length) warnings.push(`${plural(unresolved.length, 'image')} left out (only https image URLs are embedded).`)
    if (truncated) warnings.push(`The document was cut at ${MAX_MARKDOWN_CHARS.toLocaleString('en')} characters / its block limit.`)
    const { tiptapToDocx } = await import('~/files/docxConvert')
    const title = fileBase(strArg(input, 'title', 80), 'Document')
    const placed = await content.addFile(await tiptapToDocx(json), `${title}.docx`)
    if (!placed) throw new Error('This screen is locked, so nothing can be added to it. Unlock it first.')
    return {
      content: [`Added the Word document "${placed.title}"${placed.widgetId ? ` as widget ${placed.widgetId}` : ''}${Object.keys(images).length ? ` with ${plural(Object.keys(images).length, 'image')}` : ''}. It opens in the document editor and the user can edit it.`, ...warnings.slice(0, 6).map((w) => `Warning: ${w}`)].join('\n'),
      meta: { widgetId: placed.widgetId }
    }
  }

  async function media(input: Record<string, unknown>): Promise<ToolResult> {
    const url = httpsUrl(strArg(input, 'url', 2000), 'media')
    const noteId = strArg(input, 'note', 80)
    const note = noteId ? host.elements.list().find((e) => e.id === noteId) : undefined
    if (noteId && (!note || note.kind !== 'note')) throw new Error(`No sticky note "${noteId}" on this screen (call canvas_elements op "list" for ids).`)

    const file = await content.download(url)
    const visual = file.kind === 'image' || file.kind === 'video'
    if (noteId) {
      if (!visual) throw new Error(`A sticky note can hold a picture or a clip, not a .${file.ext} file. Add it with as:"widget" instead.`)
      const src = await content.publish(file.blob, file.name)
      const plan = planElementOps([{ op: 'update', id: noteId, media: { kind: file.kind, src } }], host.elements.list(), host.elements.canvas())
      const done = host.elements.apply(plan)
      if (!done) throw new Error('This screen is locked, so the note cannot be changed. Unlock it first.')
      return { content: `Put the ${file.kind} "${file.name}" into the sticky note ${noteId}.`, meta: { noteId } }
    }

    const as = input.as === 'widget' ? 'widget' : 'element'
    if (visual && as === 'element') {
      const src = await content.publish(file.blob, file.name)
      const plan = planElementOps([{ op: 'add', kind: file.kind, src }], host.elements.list(), host.elements.canvas())
      const done = host.elements.apply(plan)
      if (!done) throw new Error('This screen is locked, so nothing can be added to it. Unlock it first.')
      return { content: `Added the ${file.kind} "${file.name}" to the board as element ${done.ids[0] ?? ''}. Move or resize it with arrange_canvas.`, meta: { elementId: done.ids[0] } }
    }
    const placed = await content.addFile(file.blob, strArg(input, 'title', 80) ? `${fileBase(strArg(input, 'title', 80), 'File')}.${file.ext}` : file.name)
    if (!placed) throw new Error('This screen is locked, so nothing can be added to it. Unlock it first.')
    return { content: `Added "${placed.title}" (${file.kind}) to the canvas${placed.widgetId ? ` as widget ${placed.widgetId}` : ''}.`, meta: { widgetId: placed.widgetId } }
  }

  async function site(input: Record<string, unknown>): Promise<ToolResult> {
    const url = httpsUrl(strArg(input, 'url', 2000), 'site')
    const id = await content.addSite(url, strArg(input, 'title', 80))
    if (!id) throw new Error('This screen is locked, so nothing can be added to it. Unlock it first.')
    const locked = content.webEmbedAllowed?.() === false
    return {
      content: `Opened ${new URL(url).hostname} in a web widget (${id}).${locked ? ' Note: this account cannot show web pages in widgets (it needs the Lite plan), so the widget shows an upgrade note instead of the page — tell the user.' : ''}`,
      meta: { widgetId: id, locked }
    }
  }

  return async function executeContentTool(input: Record<string, unknown>): Promise<ToolResult> {
    switch (input.op) {
      case 'sheet': return sheet(input)
      case 'sheet_edit': return sheetEdit(input)
      case 'doc': return doc(input)
      case 'media': return media(input)
      case 'site': return site(input)
      default: throw new Error(`add_content needs op: ${CONTENT_OPS.join(', ')}.`)
    }
  }
}

