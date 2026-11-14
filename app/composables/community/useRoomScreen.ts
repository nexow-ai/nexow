// Watching a room's pinned live screen (0212): read-only, as a spectator.
//
// The screen is a screen-collab session (0129) its owner attached to the room. Spectators
// are not on that session's roster and never touch its channels or tables. They:
//   - load a snapshot (room_screen_snapshot: the layout and the widgets' docs),
//   - listen on the private topic `room-screen:<roomId>` for NOTICES of what changed (a
//     layout rev, a doc key — never the data),
//   - and fetch what changed (room_screen_docs), after a 0–2 s jitter that also coalesces a
//     burst, so a busy public room doesn't stampede the database.
// The widgets then run in spectator sandboxes (Runtime's `spectator`), which give them market
// reads only — see ~/widgets/bridge/spectatorGate.
//
// Never mounted as a workspace screen: it doesn't enter the Screens tab, the outbox or sync.

import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import type { Database, Json } from '~/types/database.types'
import type { Dashboard } from '~/widgets/dashboards/types'
import type { WidgetVersion } from '~/widgets/db'
import { widgetChildId } from '~/sync/docTypes'

export interface SpectatorWidget {
  /** The placement on the screen (geometry, title). */
  placement: Dashboard['widgets'][number]
  /** The version to run, when its doc arrived. */
  version: WidgetVersion | null
}

type DocKey = { collection: string, docId: string }
type DocRow = DocKey & { data: unknown, deleted?: boolean }

/** The widgets a screen shows, with the version each runs. Pure. */
export function spectatorWidgets(layout: Dashboard | null, docs: Map<string, unknown>): SpectatorWidget[] {
  if (!layout || !Array.isArray(layout.widgets)) return []
  return layout.widgets
    .filter((w) => !w.hidden)
    .map((placement) => {
      const head = docs.get(`widget|${placement.id}`) as { activeVersionId?: string | null } | undefined
      const versionId = head?.activeVersionId
      const versionDoc = versionId ? docs.get(`widget-version|${widgetChildId(placement.id, versionId)}`) as { version?: WidgetVersion } | undefined : undefined
      return { placement, version: versionDoc?.version ?? null }
    })
}

/** A random delay in [0, max) ms — spreads a crowd's refetches. */
export function jitter(max = 2000): number {
  return Math.floor(Math.random() * max)
}

export function useRoomScreen(roomId: Ref<string | null>) {
  const supabase = useSupabaseClient<Database>()
  const title = ref<string | null>(null)
  const layout = shallowRef<Dashboard | null>(null)
  const docs = shallowRef(new Map<string, unknown>())
  const loading = ref(false)
  /** The room has no screen, or it went away. */
  const absent = ref(false)

  let channel: { unsubscribe: () => unknown } | null = null
  let pendingKeys = new Map<string, DocKey>()
  let pendingLayout = false
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let seq = 0

  function applyDocs(rows: DocRow[]): void {
    const next = new Map(docs.value)
    for (const r of rows) {
      const key = `${r.collection}|${r.docId}`
      if (r.deleted) next.delete(key)
      else next.set(key, r.data)
    }
    docs.value = next
  }

  async function loadSnapshot(): Promise<void> {
    const rid = roomId.value
    if (!rid) return
    const mine = ++seq
    loading.value = true
    try {
      const { data, error } = await supabase.rpc('room_screen_snapshot', { p_room: rid })
      if (mine !== seq) return
      const snap = data as null | { title?: string, layout?: Dashboard | null, docs?: DocRow[] }
      if (error || !snap) {
        absent.value = true
        layout.value = null
        docs.value = new Map()
        return
      }
      absent.value = false
      title.value = snap.title ?? null
      layout.value = snap.layout ?? null
      docs.value = new Map()
      applyDocs(snap.docs ?? [])
    } finally {
      if (mine === seq) loading.value = false
    }
  }

  async function flush(): Promise<void> {
    flushTimer = null
    const rid = roomId.value
    if (!rid) return
    if (pendingLayout) {
      // A layout move can add widgets whose docs we've never seen: take the whole snapshot.
      pendingLayout = false
      pendingKeys = new Map()
      await loadSnapshot()
      return
    }
    const keys = [...pendingKeys.values()].slice(0, 50)
    pendingKeys = new Map()
    if (!keys.length) return
    const { data, error } = await supabase.rpc('room_screen_docs', { p_room: rid, p_keys: keys as unknown as Json })
    if (!error && Array.isArray(data)) applyDocs(data as unknown as DocRow[])
  }

  function schedule(): void {
    if (!flushTimer) flushTimer = setTimeout(() => void flush(), jitter())
  }

  function subscribe(rid: string): void {
    unsubscribe()
    channel = supabase
      .channel(`room-screen:${rid}`, { config: { private: true } })
      .on('broadcast', { event: 'change' }, (payload) => {
        const p = payload.payload as { kind?: string, collection?: string, docId?: string } | undefined
        if (p?.kind === 'layout') pendingLayout = true
        else if (p?.kind === 'doc' && p.collection && p.docId) pendingKeys.set(`${p.collection}|${p.docId}`, { collection: p.collection, docId: p.docId })
        else return
        schedule()
      })
      .subscribe()
  }

  function unsubscribe(): void {
    void channel?.unsubscribe()
    channel = null
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = null
    pendingKeys = new Map()
    pendingLayout = false
  }

  watch(roomId, (rid) => {
    unsubscribe()
    layout.value = null
    docs.value = new Map()
    if (!rid) return
    void loadSnapshot()
    subscribe(rid)
  }, { immediate: true })

  onBeforeUnmount(unsubscribe)

  const widgets = computed(() => spectatorWidgets(layout.value, docs.value))
  return { title, layout, widgets, loading, absent, reload: loadSnapshot }
}
