// The messages of a chat turn the server assembles from `turn` (the mobile app),
// shared by the two routes that must agree on them byte for byte:
// /api/widgets/generate, which runs the turn, and /api/widgets/prewarm, which writes
// the prompt cache for its leading context block while the user is still typing.
// Built in two places, the blocks drifted and every pre-warm missed.

import type { H3Event } from 'h3'
import type { GenProvider } from '../../app/codegen/widgetPrompt'
import type { ChatTurn } from '../../app/codegen/widgetToolLoop'
import type { WidgetFile } from '../../app/widgets/files'
import { validateWidgetChatBody } from './requestGuards'
import { turnVenueContextFor, type TurnVenueContext } from './turnContext'
import { isWidgetTurn, messagesForTurn, type WidgetTurnRequest } from './widgetTurn'

/** The fields of a request body a server-assembled turn reads and fills. */
export interface TurnCarrier {
  turn?: WidgetTurnRequest
  messages?: ChatTurn[]
  previousCode?: string
  previousFiles?: WidgetFile[]
  providers?: GenProvider[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  userText?: string
  label?: string
}

export interface TurnRequestDeps {
  contextFor?: (event: H3Event, relevantTo: string) => Promise<TurnVenueContext | null>
}

/**
 * Turn a body's `turn` into the chat `messages` the web client would have sent, in
 * place. A client that cannot assemble a chat turn sends no venue context either, so
 * the caller's own connections give the cards, briefs and doc index the web tab would
 * have sent (utils/turnContext.ts). Best-effort: a context that cannot be read, or
 * that would not fit the request caps, leaves the turn without one.
 *
 * Does nothing to a body that already carries `messages`, or no well-formed `turn`.
 */
export async function applyWidgetTurn(event: H3Event, body: TurnCarrier, deps: TurnRequestDeps = {}): Promise<void> {
  if (!body || Array.isArray(body.messages) || !isWidgetTurn(body.turn)) return
  const contextFor = deps.contextFor ?? turnVenueContextFor
  const turn = body.turn
  const previous = { code: body.previousCode, files: body.previousFiles }
  if (!body.providers?.length) {
    const relevantTo = [turn.text, body.previousCode ?? '', ...(body.previousFiles ?? []).map((f) => f.code)].join('\n')
    const context = await contextFor(event, relevantTo)
    if (context) {
      const messages = messagesForTurn(turn, previous, context)
      if (!validateWidgetChatBody({ ...body, messages, docIndex: context.docIndex })) {
        body.providers = context.providers
        body.docIndex = context.docIndex
        body.messages = messages
      }
    }
  }
  body.messages ??= messagesForTurn(turn, previous, { providers: body.providers, docIndex: body.docIndex })
  body.userText ??= turn.text
  body.label ??= turn.text.slice(0, 200)
}

/** The cached leading block of a chat turn's messages — what a pre-warm writes. */
export function leadingContextBlock(messages: readonly ChatTurn[] | undefined): string | null {
  const first = messages?.[0]?.content
  if (!Array.isArray(first)) return null
  const block = first[0] as { type?: string; text?: unknown } | undefined
  return block?.type === 'text' && typeof block.text === 'string' ? block.text : null
}
