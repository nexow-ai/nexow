// A widget sent privately to one person, recipient side (0156).
//
// CONTRACT: supabase/migrations/0156_widget_direct_shares.sql.
//
//   * widget_direct_shares — one row per share, readable by its sender and its
//     recipient only (RLS). Anyone else, signed in or not, reads NOTHING — which
//     is indistinguishable from a share that was taken back, on purpose.
//   * accept_widget_share(p_share_id) — security definer, recipient only. Files a
//     copy in the recipient's own user_docs (a `widget` head + one
//     `widget-version`) and returns that widget's id; a second call returns the
//     same id while the copy still exists.
//   * 0158 — a share never carries the sender's prompt. The `prompt` column
//     stays (always null) for clients built against 0156; this one no longer
//     selects it, so it reads the same before and after 0158 is applied, and
//     shows no prompt either way.
//
// Reads go through the viewer's own session (the /p/[id] and /r/[id] restricted
// path): there is no anonymous snapshot, because there is nothing public here.
// The same flow on mobile is nexow-mobile's WidgetSharesRepository.

import type { SupabaseClient } from '@supabase/supabase-js'
import { PROFILE_PUBLIC_COLUMNS } from '~/account/profileColumns'
import { isWidgetShareId } from '~/utils/community/widgetShareUrl'
import { isCloudMode } from '~/sync/mode'
import { createWidgetRecord, getWidgetRecord } from '~/widgets/db'

export interface WidgetShareSender {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

export interface WidgetDirectShare {
  id: string
  senderId: string
  recipientId: string
  /** The sender's widget the snapshot was taken from — theirs, not the viewer's
   *  unless the viewer is the sender. */
  sourceWidgetId: string | null
  title: string
  code: string
  files: unknown[]
  createdAt: string
  acceptedAt: string | null
  /** The recipient's copy, once they added it. */
  acceptedWidgetId: string | null
  sender: WidgetShareSender | null
  /** Only fetched when the viewer is the sender ("Sent to …"). */
  recipient: WidgetShareSender | null
}

/**
 * Why a share could not be read or added, in terms the page can word:
 *
 *   notFound     — no row for this viewer: never theirs, or taken back (P0002).
 *   signedOut    — the server saw no session (42501 from the RPC).
 *   unavailable  — the table or the RPC is not deployed on this backend yet
 *                  (PGRST202 / 42883 / 42P01 / PGRST205).
 *   network      — the request never got an answer.
 *   other        — anything else; `detail` carries the server's words.
 */
export type WidgetShareProblem = 'notFound' | 'signedOut' | 'unavailable' | 'network' | 'other'

export class WidgetShareError extends Error {
  constructor(readonly problem: WidgetShareProblem, readonly detail?: string) {
    super(detail || problem)
    this.name = 'WidgetShareError'
  }
}

interface PostgrestLikeError {
  code?: string | null
  message?: string | null
}

/** Classify a PostgREST / fetch failure. Exported for tests. */
export function widgetShareProblemOf(error: unknown): WidgetShareProblem {
  if (!error) return 'other'
  const { code, message } = error as PostgrestLikeError
  switch (code) {
    case 'PGRST202': // function not in the schema cache
    case 'PGRST205': // table not in the schema cache
    case '42883': // undefined_function
    case '42P01': // undefined_table
      return 'unavailable'
    case 'P0002':
      return 'notFound'
    case '42501':
      return 'signedOut'
  }
  // supabase-js turns a failed fetch into an error with no code whose message is
  // the TypeError's ("Failed to fetch", "Load failed", "NetworkError …").
  if (error instanceof TypeError) return 'network'
  if (!code && typeof message === 'string' && /fetch|network|load failed/i.test(message)) return 'network'
  return 'other'
}

function toError(error: unknown): WidgetShareError {
  if (error instanceof WidgetShareError) return error
  const message = (error as PostgrestLikeError | null)?.message ?? undefined
  return new WidgetShareError(widgetShareProblemOf(error), message ?? undefined)
}

// Never `prompt`: the sender's prompt is not the recipient's to read (0158).
const SHARE_COLUMNS =
  'id, sender_id, recipient_id, source_widget_id, title, code, files, created_at, accepted_at, accepted_widget_id'

interface ShareRow {
  id: string
  sender_id: string
  recipient_id: string
  source_widget_id?: string | null
  title: string
  code: string
  files: unknown
  created_at: string
  accepted_at: string | null
  accepted_widget_id: string | null
}

export function shareFromRow(
  row: ShareRow,
  sender: WidgetShareSender | null,
  recipient: WidgetShareSender | null
): WidgetDirectShare {
  return {
    id: row.id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    sourceWidgetId: row.source_widget_id?.trim() || null,
    title: row.title?.trim() || 'Widget',
    code: row.code ?? '',
    files: Array.isArray(row.files) ? row.files : [],
    createdAt: row.created_at,
    acceptedAt: row.accepted_at,
    acceptedWidgetId: row.accepted_widget_id,
    sender,
    recipient
  }
}

/**
 * Privacy (local-storage) mode keeps this device's widgets out of user_docs, so
 * the copy accept_widget_share filed server-side would never reach it. File the
 * same copy locally, under the id the server chose, so the canvas finds it.
 */
export async function fileShareLocally(
  widgetId: string,
  from: Pick<WidgetDirectShare, 'code' | 'files' | 'senderId'>
): Promise<void> {
  if (isCloudMode()) return
  if (await getWidgetRecord(widgetId)) return
  const versionId = crypto.randomUUID()
  await createWidgetRecord(widgetId, [{
    id: versionId,
    // Never the sender's prompt — the server-side copy has none either (0158).
    prompt: '',
    code: from.code,
    ...(from.files.length ? { files: from.files as { path: string, code: string }[] } : {}),
    createdAt: Date.now(),
    provenance: { origin: 'import', authorId: from.senderId }
  }], versionId)
}

export function useWidgetDirectShare() {
  // Untyped on purpose: 0156 is newer than the generated database types, and the
  // row shape is pinned by ShareRow above, next to the code that depends on it.
  const db = useSupabaseClient() as unknown as SupabaseClient
  const auth = useAuth()

  async function profileOf(id: string): Promise<WidgetShareSender | null> {
    try {
      const { data } = await db
        .from('profiles')
        .select(PROFILE_PUBLIC_COLUMNS)
        .eq('id', id)
        .maybeSingle()
      if (!data) return null
      const p = data as unknown as WidgetShareSender
      return { id: p.id, username: p.username, display_name: p.display_name, avatar_url: p.avatar_url }
    } catch {
      // The widget is still worth showing without a name on it.
      return null
    }
  }

  /** One share, with its sender (and recipient, for the sender); null when it
   *  is gone or not the viewer's. Throws WidgetShareError otherwise. */
  async function load(shareId: string): Promise<WidgetDirectShare | null> {
    // A malformed id would come back from Postgres as 22P02 — it is simply a
    // link to nothing.
    if (!isWidgetShareId(shareId)) return null
    let row: ShareRow | null
    try {
      const { data, error } = await db
        .from('widget_direct_shares')
        .select(SHARE_COLUMNS)
        .eq('id', shareId)
        .maybeSingle()
      if (error) throw error
      row = (data as ShareRow | null) ?? null
    } catch (error) {
      throw toError(error)
    }
    if (!row) return null
    const viewer = auth.userId.value
    const [sender, recipient] = await Promise.all([
      profileOf(row.sender_id),
      viewer && viewer === row.sender_id ? profileOf(row.recipient_id) : Promise.resolve(null)
    ])
    return shareFromRow(row, sender, recipient)
  }

  /** File the share in the viewer's own widgets. Returns the new widget's id
   *  (the same one on a second call, while that copy exists). */
  async function accept(shareId: string): Promise<string> {
    try {
      const { data, error } = await db.rpc('accept_widget_share', { p_share_id: shareId })
      if (error) throw error
      if (typeof data !== 'string' || !data) throw new WidgetShareError('other')
      return data
    } catch (error) {
      throw toError(error)
    }
  }

  /** Whether the viewer still has the widget [widgetId] — the sender's original,
   *  which "Run" prefers over the share's snapshot. Read from the account's own
   *  store: user_docs (owner-only RLS) in cloud mode, this device otherwise. Any
   *  failure answers false, and the snapshot runs instead. */
  async function hasOwnWidget(widgetId: string | null): Promise<boolean> {
    if (!widgetId) return false
    try {
      if (!isCloudMode()) return !!(await getWidgetRecord(widgetId))
      const viewer = auth.userId.value
      if (!viewer) return false
      const { data, error } = await db
        .from('user_docs')
        .select('doc_id')
        .eq('user_id', viewer)
        .eq('collection', 'widget')
        .eq('doc_id', widgetId)
        .eq('deleted', false)
        .maybeSingle()
      return !error && !!data
    } catch {
      return false
    }
  }

  return { load, accept, hasOwnWidget }
}
