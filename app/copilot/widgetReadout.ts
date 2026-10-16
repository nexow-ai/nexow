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
// Plain module: no Vue, no DOM — the server imports it (see the leaf-module rule in
// server/utils/copilotUserData.ts).

import { versionFiles, type WidgetFile } from '~/widgets/files'

/** Code budget for one readout. A widget tree can reach MAX_TREE_CHARS; the model gets
 *  the start of each file up to this total and is told what was cut. */
export const READOUT_CODE_CHARS = 24_000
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

/** The model-facing text for read_widget. */
export function formatWidgetReadout(w: WidgetReadoutInput): string {
  const head = [`Widget ${w.widgetId}${w.title ? ` — "${w.title}"` : ''}`]
  if (!w.version) {
    head.push('No built version yet (the widget has no code).')
    head.push(`Runtime state (ctx.setState): ${stateText(w.state)}`)
    return head.join('\n')
  }
  const files = versionFiles({ code: w.version.code ?? '', files: w.version.files })
  const total = files.reduce((n, f) => n + f.code.length, 0)
  head.push(
    `Active version ${w.version.id}${w.versionCount ? ` (${w.versionCount} version${w.versionCount === 1 ? '' : 's'} in history)` : ''}` +
      `${w.version.createdAt ? `, built ${new Date(w.version.createdAt).toISOString()}` : ''}.`
  )
  if (w.version.prompt?.trim()) head.push(`Built from the prompt: ${capText(w.version.prompt.trim(), 600)}`)
  head.push(`Source: ${files.length} file${files.length === 1 ? '' : 's'}, ${total} chars${total > READOUT_CODE_CHARS ? ` (showing the first ${READOUT_CODE_CHARS})` : ''}.`)

  let budget = READOUT_CODE_CHARS
  const bodies: string[] = []
  for (const f of files) {
    if (budget <= 0) {
      bodies.push(`--- ${f.path} (${f.code.length} chars, omitted: code budget spent)`)
      continue
    }
    const shown = f.code.slice(0, budget)
    budget -= shown.length
    bodies.push(`--- ${f.path}\n${shown}${shown.length < f.code.length ? `\n… (truncated, ${f.code.length - shown.length} more chars)` : ''}`)
  }
  return [...head, '', ...bodies, '', `Runtime state (ctx.setState): ${stateText(w.state)}`].join('\n')
}
