// Gmail — a FAST connector: one click, signed in with Google (server-owned OAuth, see
// server/utils/googleOAuth.ts), no keys to paste. A MAIL connector (kind=social,
// messaging): it serves threads, not candles, so it implements the optional mail
// capability and a widget reads it with ctx.data.mail().
//
// One transport: everything routes through the Nitro proxy at /api/connections/gmail,
// which identifies the owner by their Nexow session and holds their encrypted Google
// tokens. The connection record carries NO secret (see GOOGLE_OAUTH_MARKER).
//
// Widgets only READ. `mailReply` (real outbound mail) exists for the Copilot, which
// confirms with the user before every send.

import type {
  Candle, DataParams, MailListParams, MailMessage, MailThread, MailThreadParams
} from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { GOOGLE_OAUTH_MARKER } from './google-calendar'
import { fetchGoogleStatus } from './lib/googleConnect'

async function call<T>(body: object): Promise<T> {
  return (await $fetch<unknown>('/api/connections/gmail', { method: 'POST', body })) as T
}

function needConn(conn: ProviderConnection | null): void {
  if (!conn) throw new Error('Connect Gmail first')
}

function needId(p: MailThreadParams): string {
  if (!p.id) throw new Error('Pass the thread id')
  return p.id
}

/** The list fields the proxy takes, with the widget-side extras dropped. */
export function mailListBody(p: MailListParams) {
  const body: { op: 'list'; q?: string; limit?: number; pageToken?: string } = { op: 'list' }
  if (p.q) body.q = String(p.q)
  if (p.limit != null) body.limit = Math.floor(Number(p.limit))
  if (p.pageToken) body.pageToken = String(p.pageToken)
  return body
}

export { GOOGLE_OAUTH_MARKER }

export const gmail: MarketProvider = {
  id: 'gmail',
  name: 'Gmail',
  description:
    'Your Gmail, signed in with Google (no keys). A MAIL connector, not a market feed: read the inbox or a Gmail search with ctx.data.mail({ q, limit }) and a conversation with ctx.data.mailThread({ id }). Read-only from widgets; the Copilot can reply in a thread after the user confirms.',
  // A Google sign-in IS the credential (stored as a non-secret marker): marking this
  // keyless would show it "connected" and "public" for everyone.
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  fastAuth: { kind: 'google', service: 'gmail' },
  async validate() {
    const status = await fetchGoogleStatus()
    if (!status.gmail) throw new Error('Gmail is not connected — sign in with Google first')
    return { accounts: status.email ? [{ id: status.email, label: status.email }] : [] }
  },
  async mailThreads(params: MailListParams, conn): Promise<{ threads: MailThread[]; nextPageToken: string | null }> {
    needConn(conn)
    return await call(mailListBody(params))
  },
  async mailThread(params: MailThreadParams, conn): Promise<MailMessage[]> {
    needConn(conn)
    return (await call<{ messages: MailMessage[] }>({ op: 'thread', id: needId(params) })).messages
  },
  async mailReply(params: MailThreadParams, conn): Promise<{ to: string }> {
    needConn(conn)
    return await call({ op: 'reply', id: needId(params), text: params.text, cc: params.cc })
  },
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error('Gmail is a mail connector — read mail with ctx.data.mail(), not history()/subscribe().')
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.('Gmail is a mail connector — read mail with ctx.data.mail(), not history()/subscribe().')
    return () => {}
  }
}
