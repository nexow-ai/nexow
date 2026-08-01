// THE SHELF, LIVE — the numbers on a catalogue card move while you look at it.
//
// A listing PAGE has been live since 0103 (`useAssetSocial`: one channel per asset,
// presence, counters). The catalogue never was: it read `install_count` once, at
// fetch time, and a shelf of forty cards is exactly where a number going stale is
// most visible — you can be watching the marketplace and see nothing happen in it.
//
// One channel for the whole grid, not one per card. Forty cards each opening their
// own subscription would be forty websocket subscriptions, and the events are
// already table-wide:
//
//   marketplace_assets UPDATE     install_count / view_count on any row
//   marketplace_activity INSERT   'forked' events, which is the only counter no
//                                 row update announces (a fork is a NEW row, and
//                                 the forked listing's own row never changes)
//
// Filtering is client-side against the rows actually on screen: a table filter would
// need one subscription per asset id, and the event volume of a marketplace is not
// the kind of thing that needs narrowing at the server.
//
// The rows are mutated IN PLACE. They are the same objects the grid renders, so a
// patched counter reaches the card without a refetch — and a card that is mid-install
// keeps its local optimistic bump because the server's number arrives on top of it.

import type { Database } from '~/types/database.types'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'

/** What just happened to a listing, for surfaces that want to react rather than
 *  only re-render (a toast, a "new listings" pill). */
export interface MarketplaceLiveEvent {
  kind: 'published' | 'installed' | 'forked'
  assetId: string | null
  /** The listing that was FORKED, for a fork event — not the fork itself. */
  originLineageId: string | null
}

type AssetRow = Database['public']['Tables']['marketplace_assets']['Row']
type ActivityRow = Database['public']['Tables']['marketplace_activity']['Row']

/**
 * Keep a list of catalogue rows in step with the marketplace.
 *
 * `rows` is a getter so the caller can swap the whole page (a new kind, a new
 * search) without rebinding the channel.
 */
export function useMarketplaceLive(
  rows: () => CatalogueAsset[],
  options: { onEvent?: (event: MarketplaceLiveEvent) => void } = {}
) {
  const supabase = useSupabaseClient<Database>()

  let channel: RealtimeChannel | null = null
  /** Counters that arrived for a listing not currently on screen. Paging to it
   *  later would otherwise show the number the first fetch happened to see. */
  const pending = new Map<string, { installCount?: number; viewCount?: number }>()

  function rowFor(assetId: string): CatalogueAsset | undefined {
    return rows().find((row) => row.assetId === assetId)
  }

  function applyCounts(assetId: string, counts: { installCount?: number; viewCount?: number }) {
    const row = rowFor(assetId)
    if (!row) {
      pending.set(assetId, { ...pending.get(assetId), ...counts })
      // Bounded: a long session on a busy marketplace must not accumulate a map of
      // every listing that ever ticked.
      if (pending.size > 400) pending.delete(pending.keys().next().value as string)
      return
    }
    // Counters only ever go up. Realtime can deliver out of order, and a card that
    // flickers backwards reads as a bug even when the final number is right.
    if (typeof counts.installCount === 'number' && counts.installCount > row.installCount) {
      row.installCount = counts.installCount
    }
    if (typeof counts.viewCount === 'number' && counts.viewCount > row.viewCount) {
      row.viewCount = counts.viewCount
    }
  }

  /** Replay anything that ticked while its card was off-screen. Call after a page
   *  of rows lands. */
  function reconcile() {
    if (!pending.size) return
    for (const row of rows()) {
      const held = pending.get(row.assetId)
      if (!held) continue
      pending.delete(row.assetId)
      applyCounts(row.assetId, held)
    }
  }

  function onAssetUpdate(row: AssetRow) {
    applyCounts(row.id, {
      ...(typeof row.install_count === 'number' ? { installCount: row.install_count } : {}),
      ...(typeof row.view_count === 'number' ? { viewCount: row.view_count } : {})
    })
  }

  function onActivity(event: ActivityRow) {
    const kind = event.kind === 'installed' || event.kind === 'forked' ? event.kind : 'published'
    // A fork is a new row elsewhere; the listing it forked never changes, so this
    // event is the ONLY thing that can move its counter without a refetch.
    if (kind === 'forked' && event.origin_lineage_id) {
      for (const row of rows()) {
        if (row.lineageId && row.lineageId === event.origin_lineage_id) row.forkCount += 1
      }
    }
    options.onEvent?.({
      kind,
      assetId: event.asset_id,
      originLineageId: event.origin_lineage_id ?? null
    })
  }

  function start() {
    if (!import.meta.client || channel) return
    channel = supabase
      .channel('marketplace-shelf')
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'marketplace_assets' },
        (payload) => onAssetUpdate(payload.new as AssetRow)
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'marketplace_activity' },
        (payload) => onActivity(payload.new as ActivityRow)
      )
      .subscribe()
  }

  function stop() {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
    pending.clear()
  }

  onBeforeUnmount(stop)

  return { start, stop, reconcile }
}
