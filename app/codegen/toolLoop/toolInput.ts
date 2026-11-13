// A tool call's way in and out of the widget loop: decoding and validating its streamed
// input, shaping what an executor answered, and reading web-search results.

import { pgSafeText } from '~/sync/pgSafe'
import type { ToolExecution, WidgetTodoItem } from '../turnEvents'
import type { ContentBlock, ToolDef, WidgetSearchResult, WidgetToolLoopOptions } from './types'

/** Coerce an executor's answer into the structured form — with text a durable checkpoint can
 *  store. A NUL or a half emoji (from a binary body, or a .slice() through a surrogate pair)
 *  is legal in a JS string and refused by Postgres jsonb, and a tool result lives on in the
 *  checkpoint's tail: one such character made every later checkpoint write of the build fail.
 *  Repaired HERE, before the model sees it, so what a resume replays is exactly what was sent. */
export function normalizeToolResult(out: string | ToolExecution): ToolExecution {
  const exec = typeof out === 'string' ? { content: out } : out
  const content = pgSafeText(exec.content)
  return content === exec.content ? exec : { ...exec, content }
}

/** set_todos input → a clean list, or null when the shape is wrong. */
export function normalizeTodos(input: Record<string, unknown>): WidgetTodoItem[] | null {
  const raw = input.items
  if (!Array.isArray(raw) || !raw.length) return null
  const items: WidgetTodoItem[] = []
  for (const it of raw.slice(0, 10)) {
    const o = (it ?? {}) as { text?: unknown; status?: unknown }
    const text = typeof o.text === 'string' ? o.text.trim() : ''
    const status = o.status === 'in_progress' || o.status === 'done' ? o.status : o.status === 'pending' ? 'pending' : null
    if (!text || !status) return null
    items.push({ text, status })
  }
  return items.length ? items : null
}

/**
 * Incrementally decode one top-level string field of a tool input from its raw,
 * still-streaming JSON. Call with the block's whole raw JSON so far; returns the value
 * decoded so far (null until the key appears). Each character is scanned once, so a
 * 45KB module costs 45KB of work however many deltas carry it. An escape cut at a
 * chunk boundary ("\" or a partial "\uXXXX") waits for the next delta.
 */
export function jsonStringReader(key: string): (raw: string) => string | null {
  const field = new RegExp(`[{,]\\s*"${key}"\\s*:\\s*"`)
  let pos = -1
  let text = ''
  let closed = false
  return (raw) => {
    if (pos < 0) {
      const m = field.exec(raw)
      if (!m) return null
      pos = m.index + m[0].length
    }
    let end = pos
    while (!closed && end < raw.length) {
      const c = raw[end]
      if (c === '"') { closed = true; break }
      if (c !== '\\') { end++; continue }
      const len = raw[end + 1] === 'u' ? 6 : 2
      if (end + len > raw.length) break
      end += len
    }
    if (end > pos) {
      // Malformed (a raw control character): stop streaming; invalidToolInput refuses it.
      try { text += JSON.parse(`"${raw.slice(pos, end)}"`) } catch { closed = true }
      pos = end
    }
    return text
  }
}

/**
 * The error a tool_use input earns when the API did not validate it (an
 * eager_input_streaming tool), or null when it is sound.
 *
 * The SDK accumulates tool input with a TOLERANT partial-JSON parser, so malformed
 * input — an unescaped quote inside a module — comes back as a silently TRUNCATED
 * string rather than an error, and running it commits half a file. So: strict-parse the
 * raw JSON the stream carried, then check the schema's required and typed fields.
 * The answer is the INVALID_JSON shape the API docs prescribe, so the model retries.
 */
export function invalidToolInput(def: ToolDef | undefined, input: unknown, raw: string | undefined): string | null {
  if (!def?.eager_input_streaming) return null
  const invalid = () => JSON.stringify({ INVALID_JSON: raw ?? JSON.stringify(input ?? null) })
  let parsed = input
  if (raw !== undefined) {
    try { parsed = JSON.parse(raw) } catch { return invalid() }
  }
  if (!parsed || typeof parsed !== 'object') return invalid()
  const fields = parsed as Record<string, unknown>
  const props = def.input_schema.properties as Record<string, { type?: string }>
  if ((def.input_schema.required ?? []).some((k) => !(k in fields))) return invalid()
  // The schemas here only use string/boolean/number, which are typeof names as-is.
  if (Object.entries(fields).some(([k, v]) => props[k]?.type && typeof v !== props[k]!.type)) return invalid()
  return null
}

/** Parse a web_search_tool_result block's content into a flat result list (mirrors
 *  the Copilot loop's parser — the wire shape is identical). */
function parseSearchResults(block: ContentBlock): { results: WidgetSearchResult[]; error?: string } {
  const content = block.content
  if (content && !Array.isArray(content) && typeof content === 'object') {
    const err = (content as Record<string, unknown>).error_code
    if (err) return { results: [], error: String(err) }
  }
  const items = Array.isArray(content) ? content : []
  const results: WidgetSearchResult[] = []
  for (const it of items) {
    if (it && typeof it === 'object') {
      const r = it as Record<string, unknown>
      if (r.type === 'web_search_result' && typeof r.url === 'string') {
        results.push({ title: typeof r.title === 'string' ? r.title : r.url, url: r.url })
      }
    }
  }
  return { results }
}

/** Surface any web searches performed this turn (server_tool_use start + result
 *  blocks) via the callbacks, de-duping results already emitted. */
export function emitSearches(
  content: ContentBlock[],
  emitted: Set<string>,
  opts: Pick<WidgetToolLoopOptions, 'onSearchStart' | 'onSearchResult'>
): void {
  for (const b of content) {
    if (b.type === 'server_tool_use' && b.name === 'web_search' && b.id) {
      const q = (b.input as Record<string, unknown> | undefined)?.query
      opts.onSearchStart?.({ toolUseId: b.id, query: typeof q === 'string' ? q : undefined })
    } else if (b.type === 'web_search_tool_result' && b.tool_use_id && !emitted.has(b.tool_use_id)) {
      emitted.add(b.tool_use_id)
      const parsed = parseSearchResults(b)
      opts.onSearchResult?.({ toolUseId: b.tool_use_id, results: parsed.results, error: parsed.error })
    }
  }
}
