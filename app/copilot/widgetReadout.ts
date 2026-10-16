// What the Copilot's read_widget hands the model: the widget itself, not just its
// runtime state.
//
// read_widget used to return `ctx.setState` only. Most widgets derive everything from
// live data and keep no state, so the model was handed `{}` for a widget rendering
// perfectly on the canvas — it could neither explain, review nor debug anything it was
// asked about. The same readout is produced by the browser executor (privacy mode /
// BYOK, local stores) and the server executor (cloud runs, user_docs), so the answer
// does not depend on where the turn runs or how the widget got there (built in the
// app, imported from a JSON backup, installed from the marketplace).
//
// The source is read in CHUNKS. A widget tree can reach MAX_TREE_CHARS (300k chars,
// ~85k tokens); handing all of it over on every read would re-send it with every later
// round of the turn even when the question is about one corner of it. Instead the
// first read carries the widget's card plus the first chunk, and each result says
// either where to continue (`offset`) or that the source has ENDED — so the model reads
// exactly as far as it needs and stops when the code does.
//
// Plain module: no Vue, no DOM — the server imports it (see the leaf-module rule in
// server/utils/copilotUserData.ts).

import { versionFiles, type WidgetFile } from '~/widgets/files'

/** Source characters per read. 300k (MAX_TREE_CHARS) takes five reads, well inside
 *  COPILOT_MAX_ROUNDS; a typical widget takes one or two. */
export const READOUT_CHUNK_CHARS = 60_000
const STATE_CHARS = 4_000

export interface WidgetReadoutVersion {
  id: string
  prompt?: string
  code?: string
  files?: WidgetFile[]
  createdAt?: number
}

export interface WidgetReadoutInput {
  widgetId: string
  title?: string
  /** The active version, or null for a widget that has not built anything yet. */
  version: WidgetReadoutVersion | null
  versionCount?: number
  state: unknown
  /** Where to resume reading the source (a `next offset` from a previous read). */
  offset?: number
}

function capText(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n… (truncated, ${s.length - max} more chars)` : s
}

function stateText(state: unknown): string {
  let s: string
  try {
    s = JSON.stringify(state ?? {})
  } catch {
    s = String(state)
  }
  return capText(s, STATE_CHARS)
}

/** Every file of the tree as one readable stream, each file under its own header. */
export function widgetSourceStream(files: WidgetFile[]): string {
  return files.map((f) => `--- ${f.path} (${f.code.length} chars)\n${f.code}`).join('\n\n')
}

function normalizeOffset(raw: unknown): number {
  const n = Math.floor(Number(raw))
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** The model-facing text for read_widget. */
export function formatWidgetReadout(w: WidgetReadoutInput): string {
  const name = `Widget ${w.widgetId}${w.title ? ` — "${w.title}"` : ''}`
  if (!w.version) {
    return [name, 'No built version yet (the widget has no code).', `Runtime state (ctx.setState): ${stateText(w.state)}`].join('\n')
  }

  const files = versionFiles({ code: w.version.code ?? '', files: w.version.files })
  const source = widgetSourceStream(files)
  const total = source.length
  const offset = normalizeOffset(w.offset)

  if (offset >= total) {
    return `${name}\nEnd of source: it is ${total} chars long and everything up to there has been read. There is no more code — do not call read_widget again for this widget's source.`
  }

  const end = Math.min(total, offset + READOUT_CHUNK_CHARS)
  const chunk = source.slice(offset, end)
  const more = end < total
  const position = `Source chars ${offset}–${end} of ${total} (${files.length} file${files.length === 1 ? '' : 's'}: ${files.map((f) => f.path).join(', ')}).`
  const tail = more
    ? `… source continues (${total - end} chars left). To keep reading, call read_widget with widgetId "${w.widgetId}" and offset ${end}. Only do so if the rest matters for the question.`
    : 'End of source — this is the whole widget. Do not call read_widget again for more code.'

  if (offset > 0) return [name, position, '', chunk, '', tail].join('\n')

  const card = [name]
  card.push(
    `Active version ${w.version.id}${w.versionCount ? ` (${w.versionCount} version${w.versionCount === 1 ? '' : 's'} in history)` : ''}` +
      `${w.version.createdAt ? `, built ${new Date(w.version.createdAt).toISOString()}` : ''}.`
  )
  if (w.version.prompt?.trim()) card.push(`Built from the prompt: ${capText(w.version.prompt.trim(), 600)}`)
  card.push(`Runtime state (ctx.setState): ${stateText(w.state)}`)
  card.push(position)
  return [...card, '', chunk, '', tail].join('\n')
}
