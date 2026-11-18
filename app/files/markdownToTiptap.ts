// Markdown → the Word editor's Tiptap JSON (the shape ~/files/docxConvert.tiptapToDocx
// writes a .docx from). Lets Copilot write a document as plain markdown and have it land
// as a real, editable Word file.
//
// Pure and deliberately small: headings, paragraphs, bullet / numbered lists (nested by
// indentation), block quotes, fenced code, rules, pipe tables, images, and the inline
// marks the converter writes (bold, italic, strike, code, links). Anything else stays
// literal text — a document must never lose words to a parser it can't explain.

import type { TiptapMark, TiptapNode } from './docxConvert'

export const MAX_MARKDOWN_CHARS = 60_000
export const MAX_DOC_BLOCKS = 800

const SAFE_HREF = /^(https?:|mailto:|tel:)/i

export interface MarkdownDocOptions {
  /** Images the markdown may reference, by the exact `src` it uses → a data: URI. Anything
   *  not listed is left out (never fetched here) and counted in `skippedImages`. */
  images?: Record<string, string>
}

export interface MarkdownDoc {
  json: TiptapNode
  /** `src`s the markdown named that had no entry in `images`. */
  skippedImages: string[]
  truncated: boolean
}

interface Ctx { images: Record<string, string>, skipped: string[] }

const text = (t: string, marks?: TiptapMark[]): TiptapNode => ({ type: 'text', text: t, ...(marks?.length ? { marks } : {}) })

// ── inline ────────────────────────────────────────────────────────────────────────────

const INLINE_SOURCE = /(\*\*|__)(?=\S)([\s\S]*?\S)\1(?![*_])|(\*|_)(?=\S)([\s\S]*?\S)\3|~~(?=\S)([\s\S]*?\S)~~|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.source

/** Marked-up text → text nodes. Nested marks recurse; an unmatched marker is just text. */
export function parseInline(src: string, marks: TiptapMark[] = []): TiptapNode[] {
  const out: TiptapNode[] = []
  let last = 0
  // A fresh regex per call: the recursion below would otherwise reset a shared lastIndex
  // under the outer loop and spin forever.
  const INLINE = new RegExp(INLINE_SOURCE, 'g')
  for (let m = INLINE.exec(src); m; m = INLINE.exec(src)) {
    if (m.index > last) out.push(text(src.slice(last, m.index), marks))
    if (m[2] !== undefined) out.push(...parseInline(m[2], [...marks, { type: 'bold' }]))
    else if (m[4] !== undefined) out.push(...parseInline(m[4], [...marks, { type: 'italic' }]))
    else if (m[5] !== undefined) out.push(...parseInline(m[5], [...marks, { type: 'strike' }]))
    else if (m[6] !== undefined) out.push(text(m[6], [...marks, { type: 'code' }]))
    else if (m[7] !== undefined) {
      const href = m[8]!.trim()
      out.push(...parseInline(m[7], SAFE_HREF.test(href) ? [...marks, { type: 'link', attrs: { href } }] : marks))
    }
    last = m.index + m[0].length
  }
  if (last < src.length) out.push(text(src.slice(last), marks))
  return out.filter((n) => n.text !== '')
}

function paragraph(src: string): TiptapNode {
  const content = parseInline(src.trim())
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
}

// ── blocks ────────────────────────────────────────────────────────────────────────────

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const FENCE = /^(```|~~~)\s*([\w+-]*)\s*$/
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/
const BULLET = /^(\s*)[-*+]\s+(.*)$/
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const IMAGE_LINE = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim())
}

function imageNode(alt: string, src: string, ctx: Ctx): TiptapNode | null {
  const uri = ctx.images[src]
  if (!uri) {
    ctx.skipped.push(src)
    return null
  }
  return { type: 'image', attrs: { src: uri, alt } }
}

function indentOf(s: string): number {
  return s.replace(/\t/g, '    ').length - s.replace(/\t/g, '    ').trimStart().length
}

/** One list (and the lists nested under it) starting at lines[i]; returns the node and the next index. */
function parseList(lines: string[], start: number, ctx: Ctx): { node: TiptapNode, next: number } {
  const first = BULLET.exec(lines[start]!) ?? ORDERED.exec(lines[start]!)!
  const base = indentOf(first[1]!)
  const ordered = ORDERED.test(lines[start]!) && !BULLET.test(lines[start]!)
  const items: TiptapNode[] = []
  let i = start
  while (i < lines.length) {
    const line = lines[i]!
    const b = BULLET.exec(line)
    const o = ORDERED.exec(line)
    const m = b ?? o
    if (!m) break
    const ind = indentOf(m[1]!)
    if (ind < base) break
    if (ind > base) {
      // A deeper marker nests under the previous item.
      const nested = parseList(lines, i, ctx)
      const prev = items[items.length - 1]
      if (prev) (prev.content ??= []).push(nested.node)
      i = nested.next
      continue
    }
    if (!!o !== ordered) break
    const body = (b ? b[2]! : o![3]!)
    const task = /^\[( |x|X)\]\s+(.*)$/.exec(body)
    items.push({ type: 'listItem', content: [paragraph(task ? `${task[1] === ' ' ? '☐' : '☑'} ${task[2]}` : body)] })
    i++
  }
  const startAt = ordered ? Math.max(1, Number(ORDERED.exec(lines[start]!)![2]) || 1) : undefined
  return {
    node: { type: ordered ? 'orderedList' : 'bulletList', ...(startAt && startAt > 1 ? { attrs: { start: startAt } } : {}), content: items },
    next: i
  }
}

function parseBlocks(lines: string[], ctx: Ctx, budget: { left: number }): TiptapNode[] {
  const out: TiptapNode[] = []
  let i = 0
  const push = (n: TiptapNode | null) => { if (n && budget.left > 0) { out.push(n); budget.left-- } }
  while (i < lines.length && budget.left > 0) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }

    const fence = FENCE.exec(line.trim())
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && lines[i]!.trim() !== fence[1]) body.push(lines[i++]!)
      i++
      push({ type: 'codeBlock', ...(fence[2] ? { attrs: { language: fence[2] } } : {}), content: body.length ? [text(body.join('\n'))] : undefined })
      continue
    }
    const h = HEADING.exec(line)
    if (h) { push({ type: 'heading', attrs: { level: h[1]!.length }, content: parseInline(h[2]!) }); i++; continue }
    if (HR.test(line)) { push({ type: 'horizontalRule' }); i++; continue }
    const img = IMAGE_LINE.exec(line)
    if (img) { push(imageNode(img[1]!, img[2]!, ctx)); i++; continue }

    if (QUOTE.test(line)) {
      const inner: string[] = []
      while (i < lines.length && QUOTE.test(lines[i]!)) inner.push(QUOTE.exec(lines[i++]!)![1]!)
      push({ type: 'blockquote', content: parseBlocks(inner, ctx, { left: budget.left }) })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      const head = splitRow(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(splitRow(lines[i++]!))
      const cell = (type: 'tableHeader' | 'tableCell', c: string): TiptapNode => ({ type, content: [paragraph(c)] })
      const width = head.length
      push({
        type: 'table',
        content: [
          { type: 'tableRow', content: head.map((c) => cell('tableHeader', c)) },
          ...rows.map((r): TiptapNode => ({ type: 'tableRow', content: Array.from({ length: width }, (_, k) => cell('tableCell', r[k] ?? '')) }))
        ]
      })
      continue
    }
    if (BULLET.test(line) || ORDERED.test(line)) {
      const { node, next } = parseList(lines, i, ctx)
      push(node)
      i = next
      continue
    }

    // A paragraph: consecutive plain lines join with a space; two trailing spaces or a
    // backslash make a hard break.
    const para: string[] = []
    while (i < lines.length && lines[i]!.trim() && !HEADING.test(lines[i]!) && !FENCE.test(lines[i]!.trim()) && !HR.test(lines[i]!)
      && !QUOTE.test(lines[i]!) && !BULLET.test(lines[i]!) && !ORDERED.test(lines[i]!) && !IMAGE_LINE.test(lines[i]!)) {
      para.push(lines[i++]!)
    }
    if (!para.length) { push(paragraph(lines[i++]!)); continue }
    const content: TiptapNode[] = []
    para.forEach((l, k) => {
      const hard = /( {2,}|\\)$/.test(l)
      content.push(...parseInline(l.replace(/( {2,}|\\)$/, '').trim()))
      if (k < para.length - 1) content.push(hard ? { type: 'hardBreak' } : text(' '))
    })
    push(content.length ? { type: 'paragraph', content } : { type: 'paragraph' })
  }
  return out
}

export function markdownToTiptap(markdown: string, opts: MarkdownDocOptions = {}): MarkdownDoc {
  const truncated = markdown.length > MAX_MARKDOWN_CHARS
  const lines = markdown.slice(0, MAX_MARKDOWN_CHARS).replace(/\r\n?/g, '\n').split('\n')
  const ctx: Ctx = { images: opts.images ?? {}, skipped: [] }
  const budget = { left: MAX_DOC_BLOCKS }
  const content = parseBlocks(lines, ctx, budget)
  return {
    json: { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] },
    skippedImages: [...new Set(ctx.skipped)],
    truncated: truncated || budget.left <= 0
  }
}

/** Every image `src` a markdown document names, in order, without duplicates. */
export function markdownImageSrcs(markdown: string): string[] {
  const found: string[] = []
  for (const line of markdown.slice(0, MAX_MARKDOWN_CHARS).split('\n')) {
    const m = IMAGE_LINE.exec(line)
    if (m && !found.includes(m[2]!)) found.push(m[2]!)
  }
  return found
}
