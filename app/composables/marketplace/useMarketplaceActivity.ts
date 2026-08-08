// THE PUBLIC RECORD, LIVE — what is being published, installed and forked, as it
// happens.
//
// The marketplace could only ever be read as a snapshot: a catalogue of things that
// exist, with no sense of anything happening. The events were always implicit in the
// data (a new asset row IS a publication; install_count moving IS an install) but
// nothing recorded them as events, so nothing could show them in order or in motion.
//
// `marketplace_activity` is that record — append-only, written by the publish and
// install RPCs, public by construction because it describes a public marketplace.
//
// Scoping, all through the same stream:
//   global   the whole marketplace (the Discover feed)
//   actor    one person's activity (their profile)
//   lineage  one widget's life (its public lineage page)
//
// ONE realtime channel serves every mounted feed. Discover and an AssetPage can both
// show an ActivityFeed at once; each used to call supabase.channel('marketplace-activity')
// and the second .on() after subscribe() threw. The shared bus below keeps a single
// subscribed channel and fans inserts out to every live listener.

import type { Database } from '~/types/database.types'

export type ActivityKind = 'published' | 'installed' | 'forked'

export interface ActivityEvent {
  id: string
  kind: ActivityKind
  assetId: string | null
  lineageId: string | null
  actorId: string | null
  actorUsername: string
  title: string
  assetKind: string
  originUsername: string
  createdAt: string
}

export interface ActivityScope {
  /** One person's activity, for a profile page. */
  actorId?: string
  /** One widget's activity, for a lineage page. */
  lineageId?: string
  limit?: number
}

type ActivityRow = Database['public']['Tables']['marketplace_activity']['Row']
type ActivityClient = ReturnType<typeof useSupabaseClient<Database>>
type ActivityChannel = ReturnType<ActivityClient['channel']>
type InsertListener = (event: ActivityEvent) => void

function toEvent(row: ActivityRow): ActivityEvent {
  return {
    id: row.id,
    kind: (row.kind === 'installed' || row.kind === 'forked' ? row.kind : 'published'),
    assetId: row.asset_id,
    lineageId: row.lineage_id,
    actorId: row.actor_id,
    actorUsername: row.actor_username ?? '',
    title: row.title ?? '',
    assetKind: row.kind_of ?? 'widget',
    originUsername: row.origin_username ?? '',
    createdAt: row.created_at
  }
}

/** Most events one feed holds. New arrivals push old ones off the end rather than
 *  growing a list nobody scrolls to the bottom of. */
const MAX_EVENTS = 60

const CHANNEL_TOPIC = 'marketplace-activity'

/** Shared realtime bus — one channel, N listeners (Discover + AssetPage + Profile). */
const insertListeners = new Set<InsertListener>()
let sharedChannel: ActivityChannel | null = null
let sharedClient: ActivityClient | null = null

function ensureSharedChannel(client: ActivityClient): void {
  if (sharedChannel) return
  sharedClient = client
  sharedChannel = client
    .channel(CHANNEL_TOPIC)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'marketplace_activity'
    }, (payload) => {
      const event = toEvent(payload.new as ActivityRow)
      for (const listener of insertListeners) listener(event)
    })
    .subscribe()
}

function releaseSharedChannel(listener: InsertListener): void {
  insertListeners.delete(listener)
  if (insertListeners.size > 0 || !sharedChannel || !sharedClient) return
  void sharedClient.removeChannel(sharedChannel)
  sharedChannel = null
  sharedClient = null
}

export function useMarketplaceActivity(scope: () => ActivityScope = () => ({})) {
  const supabase = useSupabaseClient<Database>()

  const events = ref<ActivityEvent[]>([])
  const loading = ref(false)
  let listening = false

  function matchesScope(event: ActivityEvent, current: ActivityScope): boolean {
    if (current.actorId && event.actorId !== current.actorId) return false
    if (current.lineageId && event.lineageId !== current.lineageId) return false
    return true
  }

  function onInsert(event: ActivityEvent): void {
    if (!matchesScope(event, scope())) return
    // Guard against a double-delivery racing the initial load.
    if (events.value.some((e) => e.id === event.id)) return
    events.value = [event, ...events.value].slice(0, MAX_EVENTS)
  }

  async function load(): Promise<void> {
    if (!import.meta.client) return
    const current = scope()
    loading.value = true
    try {
      let query = supabase
        .from('marketplace_activity')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(Math.min(current.limit ?? MAX_EVENTS, MAX_EVENTS))
      if (current.actorId) query = query.eq('actor_id', current.actorId)
      if (current.lineageId) query = query.eq('lineage_id', current.lineageId)
      const { data } = await query
      events.value = (data ?? []).map(toEvent)
    } catch {
      // An unreachable feed shows what it already had rather than an error state.
    } finally {
      loading.value = false
    }
  }

  function stop(): void {
    if (!listening) return
    listening = false
    releaseSharedChannel(onInsert)
  }

  /** Live tail. Filtering happens client-side because a scope can be either column
   *  (or neither), and one subscription is cheaper than three conditional ones. */
  function start(): void {
    if (!import.meta.client || listening) return
    listening = true
    insertListeners.add(onInsert)
    ensureSharedChannel(supabase)
  }

  onBeforeUnmount(stop)

  return { events, loading, load, start, stop }
}

/** Test hook — drop the shared bus between cases. */
export function __resetMarketplaceActivityBus(): void {
  insertListeners.clear()
  if (sharedChannel && sharedClient) void sharedClient.removeChannel(sharedChannel)
  sharedChannel = null
  sharedClient = null
}
