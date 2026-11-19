// Widgets sent privately to the viewer, as invitations — ONE source for every
// surface that shows them (the notifications inbox, the message that carried the
// link, the arrival toast), so adding or declining in one place is what the other
// two show.
//
// CONTRACT: supabase/migrations/0156_widget_direct_shares.sql (+0158, 0159).
// Nothing here is new on the server:
//
//   * the inbox is `widget_direct_shares` read through the viewer's own session
//     (RLS: the two parties only) — there is no `profile_notifications` type for a
//     share, so the invitation rows are built from the shares themselves;
//   * adding is accept_widget_share (see useWidgetDirectShare);
//   * declining is the parties' DELETE policy ("unsend / dismiss"). It removes the
//     row, so the refusal itself is only remembered on this device (see
//     ~/utils/share/widgetShareInvite);
//   * arrival is heard through the DM that carries the link (`dm_messages` is in
//     the realtime publication, `widget_direct_shares` is not): the event is a
//     ping to re-read the inbox. So a share added or declined on ANOTHER device
//     is seen at the next read, not live.
//
// Singleton (module-level refs) like useCommunityNotifications: the dock owns
// load/start/stop over the session, so the bell is right with every panel closed.

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import { fileShareLocally, useWidgetDirectShare, WidgetShareError, type WidgetShareProblem } from '~/composables/share/useWidgetDirectShare'
import { isCloudMode } from '~/sync/mode'
import { isWidgetShareId } from '~/utils/community/widgetShareUrl'
import {
  inviteFromRow,
  inviteRole,
  inviteStatus,
  parseInviteIds,
  rememberInviteId,
  type WidgetInvite,
  type WidgetInviteLoad,
  type WidgetInvitePerson,
  type WidgetInviteRow,
  type WidgetInviteStatus
} from '~/utils/share/widgetShareInvite'

export interface WidgetInviteEntry {
  load: WidgetInviteLoad
  invite: WidgetInvite | null
  busy: 'adding' | 'declining' | null
  fetchedAt: number
}

/** Never `code` / `files`: a card needs neither, and a share can weigh a megabyte. */
const INVITE_COLUMNS = 'id, sender_id, recipient_id, title, created_at, accepted_at, accepted_widget_id'
const INBOX_LIMIT = 20
/** A card mounted again within this window trusts what is already known. */
const FRESH_MS = 30_000

const entries = ref<Record<string, WidgetInviteEntry>>({})
/** Shares sent TO the viewer that the inbox lists, newest first: the pending
 *  ones, plus those answered during this session so their outcome stays visible. */
const incomingIds = ref<string[]>([])
const declinedIds = ref<string[]>([])
const seenIds = ref<string[]>([])
const loading = ref(false)
/** The last share that landed live — the dock turns it into a toast. */
const arrival = ref<{ shareId: string, nonce: number } | null>(null)

let owner: string | null = null
let channel: RealtimeChannel | null = null
let channelSeq = 0
const inflight = new Map<string, Promise<void>>()
/** The inbox has been read at least once for this account. */
let inboxRead = false
let arrivalRead: Promise<void> | null = null
let arrivalQueued = false

const memoryKey = (kind: 'declined' | 'seen', uid: string) => `nexow-widget-invites-${kind}:${uid}`

function readMemory(kind: 'declined' | 'seen', uid: string): string[] {
  try {
    return typeof localStorage === 'undefined' ? [] : parseInviteIds(localStorage.getItem(memoryKey(kind, uid)))
  } catch {
    return []
  }
}

function writeMemory(kind: 'declined' | 'seen', uid: string | null, ids: string[]): void {
  if (!uid) return
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(memoryKey(kind, uid), JSON.stringify(ids))
  } catch {
    // A full or blocked store only costs the memory of a refusal.
  }
}

function statusOf(shareId: string): WidgetInviteStatus {
  const entry = entries.value[shareId]
  return inviteStatus(entry?.load, entry?.invite, declinedIds.value.includes(shareId))
}

/** Pending invitations the viewer has not looked at yet — the bell's share. */
const unseenCount = computed(() =>
  incomingIds.value.filter((id) => statusOf(id) === 'pending' && !seenIds.value.includes(id)).length
)

export interface InviteAnswer {
  ok: boolean
  /** The recipient's copy, after a successful add. */
  widgetId?: string
  problem?: WidgetShareProblem
}

/** Test-only: drop the module state between cases. */
export function resetWidgetShareInvites(): void {
  entries.value = {}
  incomingIds.value = []
  declinedIds.value = []
  seenIds.value = []
  loading.value = false
  arrival.value = null
  owner = null
  inflight.clear()
  inboxRead = false
  arrivalRead = null
  arrivalQueued = false
}

export function useWidgetShareInvites() {
  // Untyped on purpose: 0156 is newer than the generated database types (see
  // useWidgetDirectShare).
  const db = useSupabaseClient() as unknown as SupabaseClient
  const auth = useAuth()
  const direct = useWidgetDirectShare()

  /** The store describes ONE account: a switch without a reload starts over. */
  function bind(): string | null {
    const uid = auth.userId.value ?? null
    if (uid === owner) return uid
    owner = uid
    entries.value = {}
    incomingIds.value = []
    inflight.clear()
    inboxRead = false
    declinedIds.value = uid ? readMemory('declined', uid) : []
    seenIds.value = uid ? readMemory('seen', uid) : []
    return uid
  }

  function patch(shareId: string, next: Partial<WidgetInviteEntry>): void {
    const current = entries.value[shareId] ?? { load: 'loading' as const, invite: null, busy: null, fetchedAt: 0 }
    entries.value = { ...entries.value, [shareId]: { ...current, ...next } }
  }

  async function peopleOf(ids: string[]): Promise<Map<string, WidgetInvitePerson>> {
    const map = new Map<string, WidgetInvitePerson>()
    const unique = [...new Set(ids)]
    if (!unique.length) return map
    try {
      const { data } = await db.from('profiles').select('id, username, display_name, avatar_url').in('id', unique)
      for (const p of (data ?? []) as WidgetInvitePerson[]) map.set(p.id, p)
    } catch {
      // The invitation is still worth showing without a name on it.
    }
    return map
  }

  /** The icons snapshotted with the shares (0159). Asked for apart, as on mobile:
   *  a backend without the column answers the whole select with an error, and
   *  the invitation must still show — with the default icon. */
  async function iconsOf(ids: string[]): Promise<Map<string, unknown>> {
    const map = new Map<string, unknown>()
    if (!ids.length) return map
    try {
      const { data, error } = await db.from('widget_direct_shares').select('id, icon').in('id', ids)
      if (error) return map
      for (const row of (data ?? []) as { id: string, icon: unknown }[]) map.set(row.id, row.icon)
    } catch {
      // Default icon.
    }
    return map
  }

  async function hydrate(rows: WidgetInviteRow[]): Promise<WidgetInvite[]> {
    const [people, icons] = await Promise.all([
      peopleOf(rows.flatMap((r) => [r.sender_id, r.recipient_id])),
      iconsOf(rows.map((r) => r.id))
    ])
    return rows.map((row) => inviteFromRow(row, people, icons.get(row.id)))
  }

  async function fetchOne(shareId: string): Promise<void> {
    const uid = bind()
    if (!uid || !isWidgetShareId(shareId)) {
      patch(shareId, { load: 'gone', invite: null, fetchedAt: Date.now() })
      return
    }
    if (!entries.value[shareId]) patch(shareId, { load: 'loading' })
    try {
      const { data, error } = await db
        .from('widget_direct_shares')
        .select(INVITE_COLUMNS)
        .eq('id', shareId)
        .maybeSingle()
      if (error) throw error
      if (owner !== uid) return
      if (!data) {
        patch(shareId, { load: 'gone', invite: null, fetchedAt: Date.now() })
        return
      }
      const [invite] = await hydrate([data as WidgetInviteRow])
      if (owner !== uid) return
      patch(shareId, { load: 'ready', invite: invite ?? null, fetchedAt: Date.now() })
    } catch {
      if (owner !== uid) return
      patch(shareId, { load: 'error', fetchedAt: Date.now() })
    }
  }

  /** Make sure `shareId` is known (a card mounting): one request however many
   *  cards ask, and none when it was read a moment ago. */
  function ensure(shareId: string, options: { force?: boolean } = {}): Promise<void> {
    bind()
    const entry = entries.value[shareId]
    if (!options.force && entry && entry.load !== 'loading' && Date.now() - entry.fetchedAt < FRESH_MS) {
      return Promise.resolve()
    }
    const running = inflight.get(shareId)
    if (running) return running
    const request = fetchOne(shareId).finally(() => { inflight.delete(shareId) })
    inflight.set(shareId, request)
    return request
  }

  /** The viewer's pending invitations (the inbox). Shares answered during this
   *  session keep their place, so "Added" / "Declined" does not vanish on a reload
   *  of the list. */
  async function loadIncoming(): Promise<void> {
    const uid = bind()
    if (!uid) return
    loading.value = true
    try {
      const { data, error } = await db
        .from('widget_direct_shares')
        .select(INVITE_COLUMNS)
        .eq('recipient_id', uid)
        .is('accepted_at', null)
        .order('created_at', { ascending: false })
        .limit(INBOX_LIMIT)
      if (error || owner !== uid) return
      const invites = await hydrate((data ?? []) as WidgetInviteRow[])
      if (owner !== uid) return
      const now = Date.now()
      const next = { ...entries.value }
      for (const invite of invites) {
        next[invite.id] = { load: 'ready', invite, busy: next[invite.id]?.busy ?? null, fetchedAt: now }
      }
      const fresh = invites.map((i) => i.id)
      // Listed before and absent now: answered here (keep it, with its outcome) or
      // taken back by its sender (drop it — there is nothing left to answer).
      const kept = incomingIds.value.filter((id) => {
        if (fresh.includes(id)) return false
        const status = statusOf(id)
        return status === 'added' || status === 'declined'
      })
      for (const id of incomingIds.value) {
        if (!fresh.includes(id) && !kept.includes(id) && next[id]) {
          next[id] = { ...next[id]!, load: 'gone', invite: null, fetchedAt: now }
        }
      }
      entries.value = next
      incomingIds.value = [...fresh, ...kept]
      inboxRead = true
    } catch {
      // The inbox keeps what it had.
    } finally {
      loading.value = false
    }
  }

  function markSeen(shareId: string): void {
    const next = rememberInviteId(seenIds.value, shareId)
    if (next === seenIds.value) return
    seenIds.value = next
    writeMemory('seen', owner, next)
  }

  function markAllSeen(): void {
    let next = seenIds.value
    for (const id of incomingIds.value) next = rememberInviteId(next, id)
    if (next === seenIds.value) return
    seenIds.value = next
    writeMemory('seen', owner, next)
  }

  /** Take an answered invitation off the inbox list (the row's ✕). Local only:
   *  a pending one is declined instead, which is what removes it for real. */
  function dismiss(shareId: string): void {
    incomingIds.value = incomingIds.value.filter((id) => id !== shareId)
  }

  /** accept_widget_share: file the copy in the viewer's widgets. Idempotent while
   *  that copy exists, so "Open" on an added invitation goes through here too. */
  async function accept(shareId: string): Promise<InviteAnswer> {
    bind()
    if (entries.value[shareId]?.busy) return { ok: false }
    patch(shareId, { busy: 'adding' })
    try {
      const widgetId = await direct.accept(shareId)
      if (!isCloudMode()) {
        // Only this path needs the code: a privacy-mode device files its own copy.
        const full = await direct.load(shareId)
        if (full) await fileShareLocally(widgetId, full)
      }
      const invite = entries.value[shareId]?.invite
      patch(shareId, {
        load: invite ? 'ready' : entries.value[shareId]?.load ?? 'loading',
        invite: invite
          ? { ...invite, acceptedWidgetId: widgetId, acceptedAt: invite.acceptedAt ?? new Date().toISOString() }
          : null,
        fetchedAt: Date.now()
      })
      if (!invite) void ensure(shareId, { force: true })
      markSeen(shareId)
      return { ok: true, widgetId }
    } catch (error) {
      const problem = error instanceof WidgetShareError ? error.problem : 'other'
      // P0002: taken back between the card being drawn and the press.
      if (problem === 'notFound') patch(shareId, { load: 'gone', invite: null, fetchedAt: Date.now() })
      return { ok: false, problem }
    } finally {
      patch(shareId, { busy: null })
    }
  }

  /** Decline: delete the row (the recipient is a party, so RLS allows it). The
   *  sender then reads the share as no longer available. */
  async function decline(shareId: string): Promise<InviteAnswer> {
    const uid = bind()
    if (!uid) return { ok: false, problem: 'signedOut' }
    const entry = entries.value[shareId]
    if (entry?.busy) return { ok: false }
    // Only an invitation addressed to the viewer and not yet added: deleting an
    // accepted share would un-tell its sender, and a sender's own row is theirs
    // to take back from elsewhere.
    if (inviteRole(entry?.invite, uid) !== 'recipient' || entry?.invite?.acceptedWidgetId) {
      return { ok: false, problem: 'other' }
    }
    patch(shareId, { busy: 'declining' })
    try {
      const { data, error } = await db
        .from('widget_direct_shares')
        .delete()
        .eq('id', shareId)
        .eq('recipient_id', uid)
        .is('accepted_at', null)
        .select('id')
      if (error) throw error
      if (!Array.isArray(data) || !data.length) {
        // Nothing was deleted: taken back meanwhile, or added from another
        // device. Read what is true instead of claiming a refusal.
        await fetchOne(shareId)
        return { ok: false, problem: 'notFound' }
      }
      const next = rememberInviteId(declinedIds.value, shareId)
      declinedIds.value = next
      writeMemory('declined', uid, next)
      markSeen(shareId)
      patch(shareId, { load: 'gone', fetchedAt: Date.now() })
      return { ok: true }
    } catch (error) {
      const problem = error instanceof TypeError ? 'network' : 'other'
      return { ok: false, problem }
    } finally {
      patch(shareId, { busy: null })
    }
  }

  /**
   * A DM just landed for the viewer — possibly the one carrying a share's link.
   * The event is only a ping (realtime payloads are advisory, and are never read
   * for row data here): the inbox is re-read, and a pending invitation that was
   * not listed before is the one to announce. Pings that land while a read is in
   * the air collapse into one more read after it.
   */
  async function noteArrival(): Promise<void> {
    const uid = bind()
    if (!uid) return
    if (arrivalRead) {
      arrivalQueued = true
      return arrivalRead
    }
    arrivalRead = (async () => {
      do {
        arrivalQueued = false
        // Before the first read there is no "before" to compare with: whatever
        // is pending then was already there, and is not news.
        const announce = inboxRead
        const known = new Set(incomingIds.value)
        await loadIncoming()
        if (owner !== uid) return
        const landed = incomingIds.value.find((id) => !known.has(id) && statusOf(id) === 'pending')
        if (announce && landed) arrival.value = { shareId: landed, nonce: Date.now() }
      } while (arrivalQueued)
    })().finally(() => { arrivalRead = null })
    return arrivalRead
  }

  function stopRealtime(): void {
    if (!channel) return
    void db.removeChannel(channel)
    channel = null
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    const uid = bind()
    if (!uid) return
    stopRealtime()
    channel = db
      .channel(`widget-share-invites-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'dm_messages', filter: `recipient_id=eq.${uid}` },
        () => { void noteArrival() }
      )
      .subscribe()
  }

  return {
    entries,
    incomingIds,
    declinedIds,
    seenIds,
    loading,
    arrival,
    unseenCount,
    statusOf,
    ensure,
    loadIncoming,
    markSeen,
    markAllSeen,
    dismiss,
    accept,
    decline,
    noteArrival,
    startRealtime,
    stopRealtime
  }
}
