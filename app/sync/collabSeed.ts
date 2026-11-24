// Filling a brand-new live session with the owner's screen.
//
// `create_collab_session` writes the session and its roster, never any content:
// a new session's projection is EMPTY. Going live then re-binds the owner's screen
// to that projection — its widgets route there, its geometry is adopted from
// screen_collab_layout — so an empty projection reads as an empty screen, and the
// persist watcher writes that emptiness everywhere (the pointer to
// workspace_layouts, the node to the projection). That was "sharing a screen
// removed all its widgets".
//
// So going live COPIES the screen in first, in the order a joiner reads it: the
// widgets' docs, then the geometry that names them. Only after both land does the
// caller join. If any step fails the caller ends the session and leaves the screen
// exactly as it was — fail closed, never half-live.
//
// ONLY EVER FOR A SESSION THIS CLIENT JUST CREATED. Seeding a session that already
// has content would overwrite a collaborator's newer docs with this account's
// copies. A fresh session has nothing to overwrite, and the layout push below
// (expected rev 0) refuses to replace a row that already exists.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { Dashboard } from '~/widgets/dashboards/types'
import { cacheChildEntries, cacheGet } from '~/sync/cache'
import { ensureAllResident } from '~/sync/residency'
import { collabNodeOf } from '~/sync/collabLayoutSync'
import { COLLAB_BATCH_MAX, type CollabCollection, type CollabDoc } from '~/sync/collabTypes'
import { originId } from '~/sync/outbox'

type Client = SupabaseClient<Database>

/** Child collections, keyed `<widgetId>:<childId>`. */
const CHILD_COLLECTIONS: readonly CollabCollection[] = ['widget-version', 'widget-chat', 'widget-data']

/** Collections keyed by the widget id itself. The HEAD goes LAST: the head is what
 *  makes a widget exist for a reader (the routing map is built from heads), so it
 *  should never land before the versions it points at. */
const WIDGET_KEYED: readonly CollabCollection[] = ['state', 'thumbnail', 'widget']

/** Soft cap on one `collab_docs_put` call's payload. The RPC caps rows (50) and
 *  each doc (512 KB), not the request; a screen of code-heavy widgets would
 *  otherwise go up as one multi-megabyte body. A single doc over the budget
 *  still travels, alone. */
const SEED_BATCH_BYTES = 1_000_000

/**
 * Every projection doc for the widgets on one screen, read from the account cache.
 *
 * Exactly the collections the widget store ROUTES to a session (see the `_collab`
 * checks in ~/widgets/db). Links are deliberately absent: link reads and writes
 * never route to a session, so a projected link would only ever be a stale copy —
 * and the owner's mirror would copy that stale copy back over a link edited while
 * the session was live.
 */
export function collabSeedDocs(widgetIds: Iterable<string>): CollabDoc[] {
  const ids = [...new Set(widgetIds)].filter(Boolean)
  const children: CollabDoc[] = []
  const keyed: CollabDoc[] = []
  for (const id of ids) {
    for (const collection of CHILD_COLLECTIONS) {
      for (const [docId, data] of cacheChildEntries(collection, id)) {
        if (data != null) children.push({ collection, docId, data })
      }
    }
  }
  for (const collection of WIDGET_KEYED) {
    for (const id of ids) {
      const data = cacheGet(collection, id)
      if (data != null) keyed.push({ collection, docId: id, data })
    }
  }
  return [...children, ...keyed]
}

/** Split docs into RPC-sized batches: at most COLLAB_BATCH_MAX rows, and at most
 *  SEED_BATCH_BYTES of payload unless one doc is bigger on its own. Order is kept. */
export function collabSeedBatches(docs: CollabDoc[], maxBytes = SEED_BATCH_BYTES): CollabDoc[][] {
  const out: CollabDoc[][] = []
  let batch: CollabDoc[] = []
  let bytes = 0
  for (const doc of docs) {
    const size = JSON.stringify(doc.data ?? null).length
    if (batch.length && (batch.length >= COLLAB_BATCH_MAX || bytes + size > maxBytes)) {
      out.push(batch)
      batch = []
      bytes = 0
    }
    batch.push(doc)
    bytes += size
  }
  if (batch.length) out.push(batch)
  return out
}

/**
 * Copy one screen into a session this client has just created.
 *
 * True only when every doc landed AND the geometry was written as the session's
 * first row. False means the projection may be partial; the caller must end the
 * session rather than join it.
 */
export async function seedCollabSession(client: Client, sessionId: string, screen: Dashboard): Promise<boolean> {
  const ids = screen.widgets.map((w) => w.id)
  // A screen's widgets are bounded, but their children load per widget (see ~/sync/residency).
  const release = await ensureAllResident(ids).catch(() => null)
  if (!release) return false
  try {
    const origin = originId()
    for (const batch of collabSeedBatches(collabSeedDocs(ids))) {
      const { error } = await client.rpc('collab_docs_put', {
        p_session: sessionId,
        p_rows: batch.map((d) => ({
          collection: d.collection,
          docId: d.docId,
          data: d.data,
          deleted: false
        })) as unknown as Database['public']['Tables']['screen_collab_docs']['Row']['data'],
        p_origin: origin
      })
      if (error) return false
    }

    // Expected rev 0 = insert-only: it can create the row, never replace one.
    const { data, error } = await client.rpc('push_collab_layout', {
      p_session: sessionId,
      p_layout: collabNodeOf(screen) as unknown as Database['public']['Tables']['screen_collab_layout']['Row']['layout'],
      p_expected_rev: 0,
      p_origin: origin
    })
    if (error) return false
    const row = (Array.isArray(data) ? data[0] : data) as { won?: boolean } | null | undefined
    return row?.won === true
  } catch (err) {
    console.warn('[nexow] could not fill the live session', err)
    return false
  } finally { release() }
}
