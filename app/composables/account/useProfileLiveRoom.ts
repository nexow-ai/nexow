// Live room for a public profile page: ephemeral broadcast reactions/stickers,
// throttled cursor movement, and presence for the authed visitor roster. One
// channel per profile; anon visitors receive events but do not track presence
// or broadcast their own cursor.

import { computed, onBeforeUnmount, ref, watch } from 'vue'

export interface ProfilePresenceUser {
  userId: string
  name: string
  avatar: string | null
  color: string
}

export interface ProfileFloatingReaction {
  id: number
  kind: 'reaction'
  emoji: string
  x: number
  y: number
}

export interface ProfileFloatingSticker {
  id: number
  kind: 'sticker'
  stickerId: string
  x: number
  y: number
}

export type ProfileFloatingEvent = ProfileFloatingReaction | ProfileFloatingSticker

export interface ProfileRemoteCursor {
  userId: string
  name: string
  avatar: string | null
  color: string
  x: number
  y: number
  updatedAt: number
}

const CURSOR_COLORS = ['#f97316', '#22c55e', '#3b82f6', '#a855f7', '#ec4899', '#14b8a6', '#eab308']

let channelSeq = 0
let eventSeq = 0

function hashColor(input: string): string {
  let h = 0
  for (let i = 0; i < input.length; i++) h = (Math.imul(31, h) + input.charCodeAt(i)) | 0
  return CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length]!
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function useProfileLiveRoom(profileId: MaybeRefOrGetter<string | null>) {
  const supabase = useSupabaseClient()
  const auth = useAuth()
  const { openAuth } = useAuthModal()

  const presenceUsers = ref<ProfilePresenceUser[]>([])
  const floatingEvents = ref<ProfileFloatingEvent[]>([])
  const remoteCursors = ref<Map<string, ProfileRemoteCursor>>(new Map())
  const connected = ref(false)

  let channel: ReturnType<typeof supabase.channel> | null = null
  let currentProfileId: string | null = null
  let cursorTimer: ReturnType<typeof setTimeout> | null = null
  let pendingCursor: { x: number; y: number } | null = null
  let cursorCleanupTimer: ReturnType<typeof setInterval> | null = null

  const viewerCount = computed(() => presenceUsers.value.length)

  function pushFloating(event: ProfileFloatingEvent) {
    floatingEvents.value = [...floatingEvents.value, event]
    window.setTimeout(() => {
      floatingEvents.value = floatingEvents.value.filter((item) => item.id !== event.id)
    }, 2600)
  }

  function syncPresence(state: Record<string, unknown>) {
    const next: ProfilePresenceUser[] = []
    for (const entry of Object.values(state)) {
      const payloads = Array.isArray(entry) ? entry : [entry]
      for (const raw of payloads) {
        const row = raw as Partial<ProfilePresenceUser>
        if (!row.userId) continue
        next.push({
          userId: row.userId,
          name: row.name ?? 'Visitor',
          avatar: row.avatar ?? null,
          color: row.color ?? hashColor(row.userId)
        })
      }
    }
    presenceUsers.value = next
  }

  function updateRemoteCursor(payload: Partial<ProfileRemoteCursor> & { userId?: string }) {
    const userId = payload.userId
    if (!userId || userId === auth.userId.value) return
    const existing = remoteCursors.value.get(userId)
    const next = new Map(remoteCursors.value)
    next.set(userId, {
      userId,
      name: payload.name ?? existing?.name ?? 'Visitor',
      avatar: payload.avatar ?? existing?.avatar ?? null,
      color: payload.color ?? existing?.color ?? hashColor(userId),
      x: clamp01(payload.x ?? existing?.x ?? 0.5),
      y: clamp01(payload.y ?? existing?.y ?? 0.5),
      updatedAt: Date.now()
    })
    remoteCursors.value = next
  }

  function stop() {
    if (cursorTimer) {
      clearTimeout(cursorTimer)
      cursorTimer = null
    }
    pendingCursor = null
    if (cursorCleanupTimer) {
      clearInterval(cursorCleanupTimer)
      cursorCleanupTimer = null
    }
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
    }
    connected.value = false
    presenceUsers.value = []
    remoteCursors.value = new Map()
    currentProfileId = null
  }

  function trackPresence() {
    if (!channel || !auth.userId.value || !auth.isAuthenticated.value) return
    const uid = auth.userId.value
    const profile = auth.profile.value
    void channel.track({
      userId: uid,
      name: profile?.display_name || profile?.username || 'Visitor',
      avatar: profile?.avatar_url ?? null,
      color: hashColor(uid)
    })
  }

  function start(id: string) {
    if (!import.meta.client) return
    stop()
    currentProfileId = id

    // self: false — sendReaction/sendSticker already pushFloating locally for
    // instant feedback; echoing the broadcast to the sender doubles every emoji.
    channel = supabase.channel(`profile-room:${id}`, {
      config: {
        broadcast: { self: false, ack: false },
        presence: { key: auth.userId.value ?? `anon-${++channelSeq}` }
      }
    })

    channel
      .on('broadcast', { event: 'reaction' }, ({ payload }) => {
        const row = payload as { emoji?: string; x?: number; y?: number }
        if (!row.emoji) return
        pushFloating({
          id: ++eventSeq,
          kind: 'reaction',
          emoji: row.emoji,
          x: clamp01(row.x ?? Math.random()),
          y: clamp01(row.y ?? Math.random())
        })
      })
      .on('broadcast', { event: 'sticker' }, ({ payload }) => {
        const row = payload as { id?: string; x?: number; y?: number }
        if (!row.id) return
        pushFloating({
          id: ++eventSeq,
          kind: 'sticker',
          stickerId: row.id,
          x: clamp01(row.x ?? 0.5),
          y: clamp01(row.y ?? 0.5)
        })
      })
      .on('broadcast', { event: 'cursor' }, ({ payload }) => {
        updateRemoteCursor(payload as ProfileRemoteCursor)
      })
      .on('presence', { event: 'sync' }, () => {
        syncPresence(channel?.presenceState() ?? {})
      })
      .on('presence', { event: 'join' }, ({ newPresences }) => {
        for (const row of newPresences as Array<Partial<ProfilePresenceUser>>) {
          if (!row.userId) continue
          updateRemoteCursor({
            userId: row.userId,
            name: row.name,
            avatar: row.avatar,
            color: row.color,
            x: 0.5,
            y: 0.5
          })
        }
        syncPresence(channel?.presenceState() ?? {})
      })
      .on('presence', { event: 'leave' }, ({ leftPresences }) => {
        const next = new Map(remoteCursors.value)
        for (const row of leftPresences as Array<{ userId?: string }>) {
          if (row.userId) next.delete(row.userId)
        }
        remoteCursors.value = next
        syncPresence(channel?.presenceState() ?? {})
      })
      .subscribe((status) => {
        connected.value = status === 'SUBSCRIBED'
        if (status === 'SUBSCRIBED') trackPresence()
      })

    cursorCleanupTimer = setInterval(() => {
      const cutoff = Date.now() - 8000
      const next = new Map(remoteCursors.value)
      let changed = false
      for (const [userId, cursor] of next) {
        if (cursor.updatedAt < cutoff) {
          next.delete(userId)
          changed = true
        }
      }
      if (changed) remoteCursors.value = next
    }, 2000)
  }

  watch(
    () => toValue(profileId),
    (id) => {
      if (id) start(id)
      else stop()
    },
    { immediate: true }
  )

  watch(
    () => [auth.userId.value, auth.profile.value?.display_name, auth.profile.value?.avatar_url] as const,
    () => {
      if (connected.value) trackPresence()
    }
  )

  function requireAuth(): boolean {
    if (auth.userId.value) return true
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) openAuth('email')
    return false
  }

  function sendReaction(emoji: string, x = Math.random(), y = Math.random()) {
    if (!channel || !requireAuth()) return
    const payload = { emoji, x: clamp01(x), y: clamp01(y) }
    void channel.send({ type: 'broadcast', event: 'reaction', payload })
    pushFloating({ id: ++eventSeq, kind: 'reaction', emoji, x: payload.x, y: payload.y })
  }

  function sendSticker(stickerId: string, x = Math.random(), y = Math.random()) {
    if (!channel || !requireAuth()) return
    const payload = { id: stickerId, x: clamp01(x), y: clamp01(y) }
    void channel.send({ type: 'broadcast', event: 'sticker', payload })
    pushFloating({ id: ++eventSeq, kind: 'sticker', stickerId, x: payload.x, y: payload.y })
  }

  function flushCursor() {
    if (!channel || !auth.userId.value || !pendingCursor) return
    const uid = auth.userId.value
    const profile = auth.profile.value
    const payload = {
      userId: uid,
      name: profile?.display_name || profile?.username || 'Visitor',
      avatar: profile?.avatar_url ?? null,
      color: hashColor(uid),
      x: pendingCursor.x,
      y: pendingCursor.y
    }
    void channel.send({ type: 'broadcast', event: 'cursor', payload })
    pendingCursor = null
    cursorTimer = null
  }

  function broadcastCursor(x: number, y: number) {
    if (!channel || !auth.userId.value) return
    pendingCursor = { x: clamp01(x), y: clamp01(y) }
    if (cursorTimer) return
    cursorTimer = setTimeout(flushCursor, 40)
  }

  onBeforeUnmount(stop)

  return {
    connected,
    viewerCount,
    presenceUsers,
    floatingEvents,
    remoteCursors: computed(() => [...remoteCursors.value.values()]),
    sendReaction,
    sendSticker,
    broadcastCursor,
    requireAuth
  }
}
