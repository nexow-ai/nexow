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

/**
 * Follow one asset while it is on screen.
 *
 * `assetId` is a getter so a panel can switch listings without re-instantiating:
 * changing it releases the old channel and joins the new one.
 */
export function useAssetSocial(assetId: () => string | null | undefined) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const viewCount = ref(0)
  const installCount = ref(0)
  const viewers = ref<AssetViewer[]>([])
  // The room is BROADCAST, not stored: what is said while people are looking at a
  // listing together is conversation, not content. Nothing to moderate, nothing to
  // delete, nothing that outlives the tab — and the durable place for a question that
  // deserves an answer is the listing's comments, which are persisted posts.
  const messages = ref<AssetRoomMessage[]>([])
  const floating = ref<AssetFloatingReaction[]>([])
  let floatingId = 0
  /** Everyone here EXCEPT you — "3 viewing now" should not count the one person you
   *  already know about. */
  const otherViewers = computed(() => viewers.value.filter((v) => v.userId !== auth.userId.value))

  let channel: ReturnType<typeof supabase.channel> | null = null

  /** Seed the counters from the row, so the numbers are right before any event lands. */
  async function loadCounts(id: string): Promise<void> {
    const { data } = await supabase
      .from('marketplace_assets')
      .select('view_count, install_count')
      .eq('id', id)
      .maybeSingle()
    if (!data) return
    viewCount.value = data.view_count ?? 0
    installCount.value = data.install_count ?? 0
  }

  /** Count this view. Idempotent server-side, so calling it on every open is fine. */
  async function recordView(id: string): Promise<void> {
    try {
      const { data } = await supabase.rpc('record_asset_view', {
        p_asset_id: id,
        p_viewer_key: auth.userId.value ? null : viewerKey() || null
      })
      if (typeof data === 'number') viewCount.value = data
    } catch {
      // A view that fails to record is not worth surfacing — the listing still works.
    }
  }

  function leave(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
    viewers.value = []
    messages.value = []
    floating.value = []
  }

  /** Drop a floating emoji after its animation has had time to run. */
  function fade(id: number): void {
    setTimeout(() => {
      floating.value = floating.value.filter((r) => r.id !== id)
    }, 2600)
  }

  function pushFloating(emoji: string, x: number): void {
    const id = ++floatingId
    floating.value = [...floating.value.slice(-14), { id, emoji, x }]
    fade(id)
  }

  function pushMessage(message: AssetRoomMessage): void {
    if (messages.value.some((m) => m.id === message.id)) return
    messages.value = [...messages.value, message].slice(-ROOM_BACKLOG)
  }

  /** Say something in the room. Signed-in only: an anonymous voice in a room whose
   *  whole value is knowing who is talking would be noise, and unmoderatable noise. */
  function say(body: string): boolean {
    const text = body.trim().slice(0, ROOM_MESSAGE_MAX)
    const me = auth.userId.value
    if (!text || !channel || !me) return false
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
    pushMessage(message)
    void channel.send({ type: 'broadcast', event: 'say', payload: message })
    return true
  }

  /** Throw an emoji at the listing. Anyone may — including signed-out readers: a
   *  reaction says nothing about who sent it, so there is nothing to attribute. */
  function react(emoji: string, x = Math.random()): void {
    if (!channel) return
    pushFloating(emoji, x)
    void channel.send({ type: 'broadcast', event: 'react', payload: { emoji, x } })
  }

  /**
   * Join the listing's channel: presence for the roster, and postgres_changes for the
   * counters. Subscribing to the ROW rather than polling is what makes an install
   * elsewhere show up here immediately.
   */
  function join(id: string): void {
    leave()
    const me = auth.userId.value
    channel = supabase.channel(`asset:${id}`, {
      config: {
        presence: { key: me ?? `anon-${viewerKey().slice(0, 8)}` },
        // Never echo our own broadcasts: the sender already showed them locally for
        // instant feedback, and an echo doubles every message and every emoji.
        broadcast: { self: false, ack: false }
      }
    })

    channel
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'marketplace_assets',
        filter: `id=eq.${id}`
      }, (payload) => {
        const row = payload.new as { view_count?: number; install_count?: number }
        if (typeof row.view_count === 'number') viewCount.value = row.view_count
        if (typeof row.install_count === 'number') installCount.value = row.install_count
      })
      .on('broadcast', { event: 'say' }, ({ payload }) => {
        const row = payload as Partial<AssetRoomMessage>
        if (!row?.userId || typeof row.body !== 'string') return
        const body = row.body.trim().slice(0, ROOM_MESSAGE_MAX)
        if (!body) return
        pushMessage({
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
        pushFloating(row.emoji, typeof row.x === 'number' ? Math.min(1, Math.max(0, row.x)) : Math.random())
      })
      .on('presence', { event: 'sync' }, () => {
        const state = channel?.presenceState() ?? {}
        const seen = new Map<string, AssetViewer>()
        for (const entries of Object.values(state)) {
          for (const entry of entries as unknown as AssetViewer[]) {
            if (entry?.userId) seen.set(entry.userId, entry)
          }
        }
        viewers.value = [...seen.values()]
      })
      .subscribe((status) => {
        // Only signed-in visitors join the roster: an anonymous "someone is here" with
        // no name or face is presence theatre, and it would let a listing fake a crowd.
        if (status !== 'SUBSCRIBED' || !me) return
        void channel?.track({
          userId: me,
          username: auth.profile.value?.username ?? null,
          avatar: auth.profile.value?.avatar_url ?? null
        } satisfies AssetViewer)
      })
  }

  watch(
    () => assetId(),
    (id) => {
      if (!import.meta.client) return
      if (!id) {
        leave()
        return
      }
      void loadCounts(id)
      void recordView(id)
      join(id)
    },
    { immediate: true }
  )

  onBeforeUnmount(leave)

  return { viewCount, installCount, viewers, otherViewers, messages, floating, say, react }
}
