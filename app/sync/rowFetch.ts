// Reading the user's docs from the cloud, page by page (the replicator's hydration and
// delta pulls). Keyset pagination on updated_at, retried with a deadline while booting.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DocCollection, DocRow } from '~/sync/docTypes'
import { rowFromRecord } from '~/sync/docTypes'
import { touchBootActivity, withDeadline } from '~/sync/bootProgress'

export const PAGE_SIZE = 500
/** A boot page that takes longer than this is retried (attempts > 1). */
const BOOT_PAGE_TIMEOUT_MS = 20_000
const BOOT_PAGE_RETRY_MS = 600

/**
 * Fetch every row with updated_at > `sinceExclusive` ('' = everything), tie-safely.
 *
 * Pagination is KEYSET on updated_at (never OFFSET): rows written in one batched
 * upsert all share one trigger timestamp, so an equal-timestamp group straddling a
 * page boundary — or a row whose updated_at is bumped between page fetches — would
 * make an offset scan silently skip docs. When a page comes back full, the next page
 * re-queries with gte(last updated_at): the whole tie group is re-read instead of
 * skipped, and the per-key map keeps the newest copy of any row seen twice.
 * (collection, doc_id) tiebreak ordering keeps pages deterministic.
 *
 * `scope` narrows the pull to (or away from) a set of collections — the two halves
 * of the split boot hydration below. It never applies to delta pulls: a partial
 * delta would advance the watermark past rows it declined to read.
 *
 * Returns null on a query failure OR when a single tie group fills a whole page
 * (no cursor progress is possible; callers retry / surface the error).
 */
export async function fetchRowsSince(
  client: SupabaseClient,
  uid: string,
  sinceExclusive: string,
  scope?: {
    only?: readonly DocCollection[]
    except?: readonly DocCollection[]
    /** Called with each page's row count as it lands — the boot's progress bar. */
    onPage?: (rows: number) => void
    /** Boot pulls — the full pull and the snapshot delta — retry a dropped page.
     *  The live feed's delta leaves this unset (it has its own backoff), so one
     *  failure there still means "not settled". */
    attempts?: number
    /** Hand each page to the caller and keep nothing: for a scan whose rows are mostly
     *  discarded (the lazy collections), memory stays one page deep. Returns [] when set. */
    onRows?: (rows: DocRow[]) => void
  }
): Promise<DocRow[] | null> {
  const byKey = new Map<string, DocRow>()
  let cursor = sinceExclusive
  let inclusive = false
  const attempts = scope?.attempts ?? 1
  for (;;) {
    const page = await fetchPage(client, uid, cursor, inclusive, scope, attempts)
    if (!page) return null
    if (scope?.onRows) scope.onRows(page.map((r) => rowFromRecord(r)))
    else {
      for (const r of page) {
        const row = rowFromRecord(r)
        byKey.set(`${row.collection}\0${row.docId}`, row)
      }
    }
    scope?.onPage?.(page.length)
    if (page.length < PAGE_SIZE) return [...byKey.values()]
    const last = (page[page.length - 1] as { updated_at: string }).updated_at
    if (inclusive && last === cursor) return null // a ≥PAGE_SIZE tie group — cannot advance
    cursor = last
    inclusive = true
  }
}

export type PageRecord = Parameters<typeof rowFromRecord>[0]

/** One keyset page, retried when the boot asked for it. A hung request (the mobile
 *  failure where fetch never resolves) counts as a miss once the deadline passes,
 *  so the boot can fall through to the device snapshot instead of sitting on the
 *  splash until the OS finally kills the socket. */
export async function fetchPage(
  client: SupabaseClient,
  uid: string,
  cursor: string,
  inclusive: boolean,
  scope: { only?: readonly DocCollection[]; except?: readonly DocCollection[] } | undefined,
  attempts: number,
  /** The sharded boot scan's slice: an EXCLUSIVE upper bound, newest-first order (the max
   *  probe), a row limit other than a full page (the one-row probes), and live rows only
   *  (the slice pages — see pullAllRows). */
  slice?: { to?: string; descending?: boolean; limit?: number; liveOnly?: boolean }
): Promise<PageRecord[] | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) {
      touchBootActivity()
      await new Promise((r) => setTimeout(r, BOOT_PAGE_RETRY_MS))
    }
    try {
      let query = client
        .from('user_docs')
        .select('collection, doc_id, data, deleted, origin, updated_at')
        .eq('user_id', uid)
        .order('updated_at', { ascending: !slice?.descending })
        .order('collection', { ascending: !slice?.descending })
        .order('doc_id', { ascending: !slice?.descending })
        .limit(slice?.limit ?? PAGE_SIZE)
      if (scope?.only) query = query.in('collection', scope.only as string[])
      if (scope?.except) query = query.not('collection', 'in', `(${scope.except.join(',')})`)
      if (cursor) query = inclusive ? query.gte('updated_at', cursor) : query.gt('updated_at', cursor)
      if (slice?.to) query = query.lt('updated_at', slice.to)
      if (slice?.liveOnly) query = query.eq('deleted', false)
      const pending = query as unknown as Promise<{ data: PageRecord[] | null; error: { message: string } | null }>
      // Only the boot's retried pulls take a deadline. A delta pull's caller has
      // its own backoff, and a deadline there would race tests (and real gap
      // recovery) that intentionally hold a select open.
      const { data, error } = attempts > 1
        ? await withDeadline(pending, BOOT_PAGE_TIMEOUT_MS, 'cloud page timed out')
        : await pending
      if (!error && data) return data
    } catch {
      /* timeout or a thrown network error — the next attempt, or give up */
    }
  }
  return null
}
