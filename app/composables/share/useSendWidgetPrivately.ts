// A widget sent privately to one person, sender side (0156).
//
// CONTRACT: supabase/migrations/0156_widget_direct_shares.sql.
//
//   * share_widget_direct(p_recipient, p_widget_id, p_title) — security definer.
//     Snapshots the sender's ACTIVE version from their own user_docs (the
//     `widget` head + its `widget-version`), if the sender may message the
//     recipient (can_dm: they follow the sender, no block either way), and
//     returns the share's id. Nothing is posted anywhere.
//   * The share then travels as an ordinary DM — `<title>\n<origin>/ws/<id>`,
//     the exact text the mobile app's "Send privately" writes — through the
//     same send_direct_message RPC the Messages popup uses. Both clients draw
//     that message as the same card (see widgetShareIn).
//
// When the message cannot be sent, the share is taken back (the parties' delete
// policy), so nothing is left half-shared — as on mobile.
//
// The dialog is hoisted to ONE host (SendWidgetPrivatelyModal, mounted beside
// the marketplace share host): a widget box is transient and numerous, so it
// hands a request over instead of carrying a modal of its own. No useI18n here —
// every widget box calls this, and the words belong to the dialog.

import type { SupabaseClient } from '@supabase/supabase-js'
import { isCloudMode } from '~/sync/mode'
import { flushOutbox } from '~/sync/outbox'
import { widgetShareMessage } from '~/utils/community/widgetShareUrl'

/**
 * Why a widget could not be sent, in terms the dialog can word:
 *
 *   notFollower  — the server's can_dm said no: they don't follow the sender, or
 *                  one of them blocked the other (42501).
 *   notBuilt     — no live head, or no built active version, on the server
 *                  (P0002 / 22023): a widget that never built, or whose last
 *                  writes have not reached the cloud.
 *   tooMany      — the hourly burst guard (54000).
 *   unavailable  — 0156 is not deployed on this backend (PGRST202 / 42883 / …).
 *   localOnly    — the account keeps its widgets on this device only, so the
 *                  server has nothing to snapshot.
 *   signedOut    — no session on this side.
 *   messageFailed— the share was made but the DM carrying it was refused; the
 *                  share has been taken back.
 *   network      — the request never got an answer.
 *   other        — anything else; `detail` carries the server's words.
 */
export type SendWidgetProblem =
  | 'notFollower'
  | 'notBuilt'
  | 'tooMany'
  | 'unavailable'
  | 'localOnly'
  | 'signedOut'
  | 'messageFailed'
  | 'network'
  | 'other'

export class SendWidgetError extends Error {
  constructor(readonly problem: SendWidgetProblem, readonly detail?: string) {
    super(detail || problem)
    this.name = 'SendWidgetError'
  }
}

interface PostgrestLikeError {
  code?: string | null
  message?: string | null
}

/** Classify a share_widget_direct failure. Exported for tests. */
export function sendWidgetProblemOf(error: unknown): SendWidgetProblem {
  if (!error) return 'other'
  if (error instanceof SendWidgetError) return error.problem
  const { code, message } = error as PostgrestLikeError
  switch (code) {
    case 'PGRST202': // function not in the schema cache
    case 'PGRST205': // table not in the schema cache
    case '42883': // undefined_function
    case '42P01': // undefined_table
      return 'unavailable'
    case '42501':
      return 'notFollower'
    case 'P0002':
    case '22023':
      return 'notBuilt'
    case '54000':
      return 'tooMany'
  }
  if (error instanceof TypeError) return 'network'
  if (!code && typeof message === 'string' && /fetch|network|load failed/i.test(message)) return 'network'
  return 'other'
}

function toError(error: unknown): SendWidgetError {
  if (error instanceof SendWidgetError) return error
  const message = (error as PostgrestLikeError | null)?.message ?? undefined
  return new SendWidgetError(sendWidgetProblemOf(error), message ?? undefined)
}

/** The title a share is filed and announced under: the row's own limits
 *  (1–120 characters), so the message and the card say the same thing. */
export function privateShareTitle(title: string | null | undefined): string {
  return (title ?? '').trim().slice(0, 120).trim() || 'Widget'
}

/** What the dialog is sending: a widget LIVE on the canvas — its id is the
 *  `widget` head the RPC snapshots. */
export interface PrivateWidgetTarget {
  id: string
  title: string
}

/** The dialog's raw state, readable outside a component setup. */
export function sendPrivatelyState() {
  return {
    target: useState<PrivateWidgetTarget | null>('nexow-send-privately-target', () => null),
    open: useState<boolean>('nexow-send-privately-open', () => false)
  }
}

/** Open / close the one "Send privately" dialog. */
export function useSendWidgetPrivately() {
  const { target, open } = sendPrivatelyState()
  const { requireAccount } = useShareDialog()

  function start(widget: PrivateWidgetTarget) {
    if (!requireAccount()) return
    target.value = { id: widget.id, title: widget.title }
    open.value = true
  }

  /** The target is LEFT in place so the modal closes rather than vanishes;
   *  the next start() overwrites it. */
  function close() {
    open.value = false
  }

  return { target, open, start, close }
}

/** The round trip itself: snapshot for one person, then message them its link. */
export function usePrivateWidgetSender() {
  // Untyped on purpose: 0156 is newer than the generated database types (see
  // useWidgetDirectShare).
  const db = useSupabaseClient() as unknown as SupabaseClient
  const auth = useAuth()

  /** Send `widgetId` to `recipientId`. Returns the share's id. Throws
   *  SendWidgetError. */
  async function send(input: { recipientId: string, widgetId: string, title: string }): Promise<string> {
    if (!auth.userId.value) throw new SendWidgetError('signedOut')
    if (!isCloudMode()) throw new SendWidgetError('localOnly')
    // The server snapshots what is IN THE CLOUD: a version built a second ago
    // may still sit in the outbox's debounce window.
    await flushOutbox().catch(() => false)

    const title = privateShareTitle(input.title)
    let shareId: string
    try {
      const { data, error } = await db.rpc('share_widget_direct', {
        p_recipient: input.recipientId,
        p_widget_id: input.widgetId,
        p_title: title
      })
      if (error) throw error
      if (typeof data !== 'string' || !data) throw new SendWidgetError('other')
      shareId = data
    } catch (error) {
      throw toError(error)
    }

    try {
      const { error } = await db.rpc('send_direct_message', {
        p_recipient: input.recipientId,
        p_body: widgetShareMessage(title, shareId)
      })
      if (error) throw error
    } catch (error) {
      // Take the share back: a share nobody was told about is a row in someone's
      // table with no way in.
      try {
        await db.from('widget_direct_shares').delete().eq('id', shareId)
      } catch {
        // Best effort — the message is what failed, and that is what we report.
      }
      const detail = (error as PostgrestLikeError | null)?.message ?? undefined
      const problem = sendWidgetProblemOf(error)
      throw new SendWidgetError(problem === 'network' ? 'network' : 'messageFailed', detail ?? undefined)
    }
    return shareId
  }

  return { send }
}
