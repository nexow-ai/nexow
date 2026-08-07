// A LISTING, LIVE — views, who is here right now, and counters that move without a
// refresh.
//
// A marketplace asset used to be a static row with one number on it (install_count),
// read once when the catalogue loaded. Nothing about it changed while you looked at
// it, and nothing told you anyone else had ever looked at all.
//
// Three signals, deliberately different in kind:
//
//   view_count      PERSISTED, counted once per viewer (record_asset_view is
//                   idempotent). The honest historical total.
//   viewers         EPHEMERAL presence — who has this listing open right now. Costs
//                   nothing, stored nowhere, gone when they leave.
//   install_count   PERSISTED, maintained by the install RPC; mirrored live so a
//                   listing you are looking at ticks up when someone installs it.
//
// The anonymous viewer key is a device-local random token. It makes the count robust
// against refreshes and second tabs — NOT against someone determined to inflate it.
// A view count is not an audited figure and must not be built as though it were.
//
// One channel PER ASSET, shared and ref-counted: the listing page mounts the
// provenance row (view/install counts) and the live room (presence + chat) at the
// same time, and both call this for the same id. Supabase's client keys a realtime
// channel by its topic string, so two independent `.channel('asset:<id>')` calls
// racing to `.on(...)` the same topic throw ("cannot add postgres_changes callbacks
// ... after subscribe()") the moment the second one tries to attach its listeners
// after the first has already subscribed — which used to take the whole listing
// page down with it. A shared entry per id, joined once and released once, is what
// lets any number of consumers watch the same asset without colliding.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Ref } from 'vue'
import type { Database } from '~/types/database.types'

const VIEWER_KEY_STORAGE = 'nexow-viewer-key'

export interface AssetViewer {
  userId: string
  username: string | null
  avatar: string | null
}

/** One thing somebody said in the room. Ephemeral by design — see below. */
export interface AssetRoomMessage {
  id: string
  userId: string
  username: string | null
  avatar: string | null
  body: string
  at: number
}

/** An emoji thrown at the listing, floating and then gone. */
export interface AssetFloatingReaction {
  id: number
  emoji: string
  /** 0..1 across the surface, so it lands in the same place on every screen. */
  x: number
}

/** Longest thing the room will carry. A listing room is for "does this do 4h?", not
 *  for essays — and nothing here is stored, so a long message is a long message
 *  nobody can scroll back to. */
export const ROOM_MESSAGE_MAX = 240
/** Messages kept on screen. */
const ROOM_BACKLOG = 40

/** The device's anonymous viewer token, minted once and kept. */
function viewerKey(): string {
  if (!import.meta.client) return ''
  try {
    const existing = localStorage.getItem(VIEWER_KEY_STORAGE)
    if (existing) return existing
    const minted = (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)).replace(/-/g, '')
    localStorage.setItem(VIEWER_KEY_STORAGE, minted)
    return minted
  } catch {
    // Private-mode storage refusal: the view still counts for signed-in users, and an
    // anonymous one simply isn't deduped. Better than throwing on a listing view.
    return ''
  }
}

type SupabaseClientT = ReturnType<typeof useSupabaseClient<Database>>
type Auth = ReturnType<typeof useAuth>

/** Everything one asset's channel owns, shared by every consumer watching that id. */
interface AssetSocialEntry {
  refCount: number
  channel: RealtimeChannel | null
  viewCount: Ref<number>
  installCount: Ref<number>
  viewers: Ref<AssetViewer[]>
  messages: Ref<AssetRoomMessage[]>
  floating: Ref<AssetFloatingReaction[]>
  floatingId: number
}

const registry = new Map<string, AssetSocialEntry>()

function createEntry(): AssetSocialEntry {
  return {
    refCount: 0,
    channel: null,
    viewCount: ref(0),
    installCount: ref(0),
    viewers: ref([]),
    messages: ref([]),
    floating: ref([]),
    floatingId: 0
  }
}

/** Seed the counters from the row, so the numbers are right before any event lands. */
async function loadCounts(entry: AssetSocialEntry, supabase: SupabaseClientT, id: string): Promise<void> {
  const { data } = await supabase
    .from('marketplace_assets')
    .select('view_count, install_count')
    .eq('id', id)
    .maybeSingle()
  if (!data) return
  entry.viewCount.value = data.view_count ?? 0
  entry.installCount.value = data.install_count ?? 0
}

/** Count this view. Idempotent server-side, so calling it once per join is fine. */
async function recordView(entry: AssetSocialEntry, supabase: SupabaseClientT, auth: Auth, id: string): Promise<void> {
  try {
    const { data } = await supabase.rpc('record_asset_view', {
      p_asset_id: id,
      p_viewer_key: auth.userId.value ? null : viewerKey() || null
    })
    if (typeof data === 'number') entry.viewCount.value = data
  } catch {
    // A view that fails to record is not worth surfacing — the listing still works.
  }
}

/** Drop a floating emoji after its animation has had time to run. */
function fade(entry: AssetSocialEntry, id: number): void {
  setTimeout(() => {
    entry.floating.value = entry.floating.value.filter((r) => r.id !== id)
  }, 2600)
}

function pushFloating(entry: AssetSocialEntry, emoji: string, x: number): void {
  const id = ++entry.floatingId
  entry.floating.value = [...entry.floating.value.slice(-14), { id, emoji, x }]
  fade(entry, id)
}

function pushMessage(entry: AssetSocialEntry, message: AssetRoomMessage): void {
  if (entry.messages.value.some((m) => m.id === message.id)) return
  entry.messages.value = [...entry.messages.value, message].slice(-ROOM_BACKLOG)
}

/**
 * Join the listing's channel: presence for the roster, and postgres_changes for the
 * counters. Subscribing to the ROW rather than polling is what makes an install
 * elsewhere show up here immediately. Called once, by whichever consumer is first to
 * acquire this id.
 */
function join(entry: AssetSocialEntry, supabase: SupabaseClientT, auth: Auth, id: string): void {
  const me = auth.userId.value
  const channel = supabase.channel(`asset:${id}`, {
    config: {
      presence: { key: me ?? `anon-${viewerKey().slice(0, 8)}` },
      // Never echo our own broadcasts: the sender already showed them locally for
      // instant feedback, and an echo doubles every message and every emoji.
      broadcast: { self: false, ack: false }
    }
  })
  entry.channel = channel

  channel
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'marketplace_assets',
      filter: `id=eq.${id}`
    }, (payload) => {
      const row = payload.new as { view_count?: number; install_count?: number }
      if (typeof row.view_count === 'number') entry.viewCount.value = row.view_count
      if (typeof row.install_count === 'number') entry.installCount.value = row.install_count
    })
    .on('broadcast', { event: 'say' }, ({ payload }) => {
      const row = payload as Partial<AssetRoomMessage>
      if (!row?.userId || typeof row.body !== 'string') return
      const body = row.body.trim().slice(0, ROOM_MESSAGE_MAX)
      if (!body) return
      pushMessage(entry, {
        id: typeof row.id === 'string' ? row.id : `${row.userId}-${Date.now()}`,
        userId: row.userId,
        username: typeof row.username === 'string' ? row.username : null,
        avatar: typeof row.avatar === 'string' ? row.avatar : null,
        body,
        at: typeof row.at === 'number' ? row.at : Date.now()
      })
    })
    .on('broadcast', { event: 'react' }, ({ payload }) => {
      const row = payload as { emoji?: unknown; x?: unknown }
      // One grapheme-ish cap: a "reaction" carrying a paragraph is not a reaction.
      if (typeof row?.emoji !== 'string' || row.emoji.length > 8) return
      pushFloating(entry, row.emoji, typeof row.x === 'number' ? Math.min(1, Math.max(0, row.x)) : Math.random())
    })
    .on('presence', { event: 'sync' }, () => {
      const state = channel.presenceState()
      const seen = new Map<string, AssetViewer>()
      for (const entries of Object.values(state)) {
        for (const viewer of entries as unknown as AssetViewer[]) {
          if (viewer?.userId) seen.set(viewer.userId, viewer)
        }
      }
      entry.viewers.value = [...seen.values()]
    })
    .subscribe((status) => {
      // Only signed-in visitors join the roster: an anonymous "someone is here" with
      // no name or face is presence theatre, and it would let a listing fake a crowd.
      if (status !== 'SUBSCRIBED' || !me) return
      void channel.track({
        userId: me,
        username: auth.profile.value?.username ?? null,
        avatar: auth.profile.value?.avatar_url ?? null
      } satisfies AssetViewer)
    })
}

/** Take a reference on `id`'s entry, joining its channel the first time anyone asks
 *  for it. */
function acquire(id: string, supabase: SupabaseClientT, auth: Auth): AssetSocialEntry {
  let entry = registry.get(id)
  if (!entry) {
    entry = createEntry()
    registry.set(id, entry)
  }
  entry.refCount += 1
  if (entry.refCount === 1) {
    void loadCounts(entry, supabase, id)
    void recordView(entry, supabase, auth, id)
    join(entry, supabase, auth, id)
  }
  return entry
}

/** Drop a reference on `id`'s entry, tearing its channel down once nobody is left
 *  watching it. */
function release(id: string, supabase: SupabaseClientT): void {
  const entry = registry.get(id)
  if (!entry) return
  entry.refCount -= 1
  if (entry.refCount > 0) return
  if (entry.channel) void supabase.removeChannel(entry.channel)
  registry.delete(id)
}

/**
 * Follow one asset while it is on screen.
 *
 * `assetId` is a getter so a panel can switch listings without re-instantiating:
 * changing it releases the old entry and acquires the new one. Any number of
 * consumers may call this for the same id at once — they share one channel.
 */
export function useAssetSocial(assetId: () => string | null | undefined) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const entryRef = shallowRef<AssetSocialEntry | null>(null)
  let heldId: string | null = null

  function releaseHeld(): void {
    if (heldId) release(heldId, supabase)
    heldId = null
    entryRef.value = null
  }

  watch(
    () => assetId(),
    (id) => {
      if (!import.meta.client) return
      releaseHeld()
      if (!id) return
      heldId = id
      entryRef.value = acquire(id, supabase, auth)
    },
    { immediate: true }
  )

  onBeforeUnmount(releaseHeld)

  const viewCount = computed(() => entryRef.value?.viewCount.value ?? 0)
  const installCount = computed(() => entryRef.value?.installCount.value ?? 0)
  const viewers = computed(() => entryRef.value?.viewers.value ?? [])
  const messages = computed(() => entryRef.value?.messages.value ?? [])
  const floating = computed(() => entryRef.value?.floating.value ?? [])
  /** Everyone here EXCEPT you — "3 viewing now" should not count the one person you
   *  already know about. */
  const otherViewers = computed(() => viewers.value.filter((v) => v.userId !== auth.userId.value))

  /** Say something in the room. Signed-in only: an anonymous voice in a room whose
   *  whole value is knowing who is talking would be noise, and unmoderatable noise. */
  function say(body: string): boolean {
    const entry = entryRef.value
    const text = body.trim().slice(0, ROOM_MESSAGE_MAX)
    const me = auth.userId.value
    if (!text || !entry?.channel || !me) return false
    const message: AssetRoomMessage = {
      id: `${me}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId: me,
      username: auth.profile.value?.username ?? null,
      avatar: auth.profile.value?.avatar_url ?? null,
      body: text,
      at: Date.now()
    }
    // Shown locally straight away; the channel is configured `self: false`, so the
    // sender never receives their own echo and nothing is doubled.
    pushMessage(entry, message)
    void entry.channel.send({ type: 'broadcast', event: 'say', payload: message })
    return true
  }

  /** Throw an emoji at the listing. Anyone may — including signed-out readers: a
   *  reaction says nothing about who sent it, so there is nothing to attribute. */
  function react(emoji: string, x = Math.random()): void {
    const entry = entryRef.value
    if (!entry?.channel) return
    pushFloating(entry, emoji, x)
    void entry.channel.send({ type: 'broadcast', event: 'react', payload: { emoji, x } })
  }

  return { viewCount, installCount, viewers, otherViewers, messages, floating, say, react }
}
