// A chat turn assembled on the server, for clients that cannot build one.
//
// The web builds each widget-chat turn itself (useWidgetChat → buildChatTurnParts):
// a cached leading block of context, the prior turns as plain text, then the current
// code tree and the request. The mobile app has none of the web's context assembly —
// and duplicating the prompt layout in Dart would be a second copy that drifts. So it
// sends just the request and its prior turns (`turn`), and the route builds the SAME
// messages here, from the same helper, before running the ordinary chat loop. Chat
// mode is what gives it the file tools (edit_file instead of a full rewrite) and the
// durable build job (the turn survives the app being closed).

import { buildChatTurnParts, type GenProvider } from '../../app/codegen/widgetPrompt'
import type { ChatTurn } from '../../app/codegen/widgetToolLoop'
import type { WidgetFile } from '../../app/widgets/files'

export interface WidgetTurnRequest {
  /** What the user asked for this turn. */
  text: string
  /** Earlier turns of this widget's conversation, oldest first, as plain text. */
  history?: { role: 'user' | 'assistant'; content: string }[]
  /** The client runs single-file widgets only: keep the whole widget in index.js. */
  singleFile?: boolean
  /** Plan mode: the turn plans and changes no files (see buildChatTurnParts). */
  plan?: boolean
  /** Files the user @-mentioned — inlined in full for the model. */
  mentionedFiles?: string[]
}

/** Prior turns kept, and the length each is cut to — the web replays plain text too. */
export const TURN_HISTORY_MAX = 20
export const TURN_HISTORY_CHARS = 8000

export const SINGLE_FILE_NOTE =
  'This widget runs on a client that loads a single module: keep the whole widget in '
  + 'index.js. Change it with edit_file where you can rather than rewriting it; do not '
  + 'create other files.'

/** Whether a body carries a well-formed `turn`. */
export function isWidgetTurn(value: unknown): value is WidgetTurnRequest {
  if (!value || typeof value !== 'object') return false
  const turn = value as Record<string, unknown>
  return typeof turn.text === 'string' && turn.text.trim().length > 0
}

/** The chat messages for [turn], shaped exactly as the web client sends them.
 *  [context] is the venue context the route derived for the caller
 *  (utils/turnContext.ts) — the capability cards, briefs and doc index the web tab
 *  puts in the same place. */
export function messagesForTurn(
  turn: WidgetTurnRequest,
  previous: { code?: string; files?: WidgetFile[] },
  context: { providers?: GenProvider[]; docIndex?: { id: string; name: string; paths: string[] }[] } = {}
): ChatTurn[] {
  const request = turn.singleFile ? `${turn.text.trim()}\n\n${SINGLE_FILE_NOTE}` : turn.text.trim()
  const { stable, volatile } = buildChatTurnParts({
    text: request,
    previousCode: previous.code,
    previousFiles: previous.files,
    providers: context.providers,
    docIndex: context.docIndex,
    plan: turn.plan === true,
    mentionedFiles: Array.isArray(turn.mentionedFiles) ? turn.mentionedFiles.filter((p): p is string => typeof p === 'string') : undefined
  })
  const history: ChatTurn[] = (Array.isArray(turn.history) ? turn.history : [])
    .filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-TURN_HISTORY_MAX)
    .map((m) => ({ role: m.role, content: m.content.slice(0, TURN_HISTORY_CHARS) }))
  return [
    { role: 'user', content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }] },
    ...history,
    { role: 'user', content: volatile }
  ]
}
