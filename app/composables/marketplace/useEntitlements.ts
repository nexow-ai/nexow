// "What have I bought?", live.
//
// A purchase is settled by the SERVER: the browser signs a transfer, and
// /api/marketplace/confirm reads it back off the chain and flips the order to
// `paid`. The tab that did the paying learns this from its own poll. Nothing else
// did — the catalogue behind the dialog, the same listing open on a phone, a second
// tab left on the shelf — so all of them kept offering to sell something already
// bought, until someone reloaded.
//
// This is the fix, as one subscription for the whole app rather than one per
// surface: marketplace_orders is published to realtime (migration 0087), and RLS
// scopes the stream to rows where the caller is the buyer or the seller. Every
// settled order announces itself, and anything showing a price re-reads.
//
// Entitlement is per LINEAGE, not per version — buying v1 includes the author's v2
// (see marketplace_has_asset_access) — so what is remembered here is ROOT ids. The
// set is a fast local answer for "did the thing I'm looking at just unlock"; the
// server remains the authority, and every surface re-asks it before acting.

import type { Database } from '~/types/database.types'
import type { RealtimeChannel } from '@supabase/supabase-js'

/** Module-level so N surfaces share ONE channel: a dozen cards each opening their
 *  own websocket subscription would be a dozen websocket subscriptions. */
let channel: RealtimeChannel | null = null
let boundUserId: string | null = null

export function useEntitlements() {
  const supabase = useSupabaseClient<Database>()
  const { userId } = useAuth()

  /** Lineage roots this account has a settled order against, learned live. Seeded
   *  empty: it is a stream of NEWS, not a cache of history — what someone bought
   *  last month arrives with the listing itself (`owned`). */
  const paidRoots = useState<string[]>('nexow-market-paid-roots', () => [])
  /** Bumped on every settlement, for surfaces that just want "something changed". */
  const rev = useState<number>('nexow-market-entitlement-rev', () => 0)

  function bind() {
    const uid = userId.value ?? null
    if (!import.meta.client) return
    if (uid === boundUserId && channel) return

    unbind()
    boundUserId = uid
    if (!uid) return

    channel = supabase
      .channel(`market-entitlements:${uid}`)
      .on(
        'postgres_changes',
        // INSERT is included so an order that arrives already settled (a resumed
        // receipt confirmed server-side) is not missed by watching only UPDATEs.
        { event: '*', schema: 'public', table: 'marketplace_orders', filter: `buyer_id=eq.${uid}` },
        (payload) => {
          const row = payload.new as { status?: string; root_id?: string } | null
          if (row?.status !== 'paid' || !row.root_id) return
          if (!paidRoots.value.includes(row.root_id)) {
            paidRoots.value = [...paidRoots.value, row.root_id]
          }
          rev.value++
        }
      )
      .subscribe()
  }

  function unbind() {
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
    }
    boundUserId = null
  }

  /** True when a settlement seen on this device covers that lineage. */
  function owns(rootId: string | null | undefined): boolean {
    return !!rootId && paidRoots.value.includes(rootId)
  }

  /** Record a purchase settled in THIS tab, so the surfaces around it update
   *  without waiting for the round trip back through realtime. */
  function markPaid(rootId: string) {
    if (!rootId) return
    if (!paidRoots.value.includes(rootId)) paidRoots.value = [...paidRoots.value, rootId]
    rev.value++
  }

  return { paidRoots, rev, bind, unbind, owns, markPaid }
}
