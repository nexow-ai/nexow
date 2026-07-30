// Connection requests: the note-bearing ask that turns two strangers into
// contacts. Sending is one RPC, answering is another, and accepting is what
// makes both sides follow each other — after which can_dm() is true both ways
// and the DM thread opens. The client never writes the table; every mutation
// goes through the security-definer RPCs in 0091.
//
// Singleton (module-level refs) like useCommunityNotifications and
// useCommunityContacts: the You tab's Requests list, the tab badge and the
// profile hero's Connect button all read one source, so accepting in one place
// updates the button in the other. The owning component drives load/start/stop
// over the panel's open state.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommentAuthor, ConnectionRequest, ProfileConnectionRequestRow } from '~/types/profileFeed'

/** Every refusal send_connection_request can raise, as the client sees it. The
 *  RPC raises these exact strings as its exception message so there is one
 *  vocabulary across the SQL, the composable and the i18n keys. */
export type ConnectionRequestError =
  | 'notSignedIn'
  | 'invalidRecipient'
  | 'invalidEmail'
  | 'noteTooLong'
  | 'blocked'
  | 'alreadyConnected'
  | 'alreadyPending'
  | 'incomingPending'
  | 'declinedRecently'
  | 'notFound'
  | 'notRecipient'
  | 'notRequester'
  | 'alreadyAnswered'
  | 'failed'

const KNOWN_ERRORS = new Set<string>([
  'notSignedIn', 'invalidRecipient', 'invalidEmail', 'noteTooLong', 'blocked',
  'alreadyConnected', 'alreadyPending', 'incomingPending', 'declinedRecently',
  'notFound', 'notRecipient', 'notRequester', 'alreadyAnswered'
])

export const CONNECTION_NOTE_MAX = 500

/** Postgres wraps a raise into { message }. Anything we don't recognise is a
 *  transport/permission failure the UI reports generically. */
function toError(message: string | undefined): ConnectionRequestError {
  const key = (message ?? '').trim()
  return KNOWN_ERRORS.has(key) ? (key as ConnectionRequestError) : 'failed'
}

/** Pending asks aimed at the viewer — the ones with Accept/Decline buttons. */
const incoming = ref<ConnectionRequest[]>([])
/** The viewer's own pending asks, so "Requested" can be withdrawn. */
const outgoing = ref<ConnectionRequest[]>([])
const loading = ref(false)
/** Request ids currently mid-RPC, so a card can disable its own buttons. */
const busyIds = ref<string[]>([])

let channel: RealtimeChannel | null = null
let channelSeq = 0
/** Whose lists are currently in `incoming`/`outgoing`, so several surfaces can
 *  ask for the data without each one re-fetching it — and so an account switch
 *  invalidates them rather than showing the previous user's requests. */
let loadedFor: string | null = null
/** Whose realtime channel is live, for the same reason. */
let channelFor: string | null = null
/** How many mounted components currently want the channel up (see
 *  useConnectionRequestsLive). Several surfaces can be alive at once — the
 *  Requests tab, a profile peek, a profile page — and the one that unmounts
 *  first must not take the channel away from the others. */
let liveConsumers = 0

const incomingCount = computed(() => incoming.value.length)

export function useConnectionRequests() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  function setBusy(id: string, busy: boolean): void {
    busyIds.value = busy
      ? [...new Set([...busyIds.value, id])]
      : busyIds.value.filter((value) => value !== id)
  }

  function isBusy(id: string): boolean {
    return busyIds.value.includes(id)
  }

  /** Attach the other participant's profile to each row. `side` names WHOSE id
   *  is the stranger on this list: incoming rows show the requester. */
  async function hydrate(
    rows: ProfileConnectionRequestRow[],
    side: 'requester_id' | 'recipient_id'
  ): Promise<ConnectionRequest[]> {
    const ids = [...new Set(rows.map((row) => row[side]))]
    if (!ids.length) return []
    const { data } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', ids)
    const byId = new Map<string, CommentAuthor & { id: string }>()
    for (const row of data ?? []) byId.set(row.id, row)
    return rows.map((row) => ({ ...row, person: byId.get(row[side]) ?? null }))
  }

  async function loadIncoming(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { incoming.value = []; return }
    const { data } = await supabase
      .from('profile_connection_requests')
      .select('*')
      .eq('recipient_id', uid)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
    incoming.value = await hydrate(data ?? [], 'requester_id')
  }

  async function loadOutgoing(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { outgoing.value = []; return }
    const { data } = await supabase
      .from('profile_connection_requests')
      .select('*')
      .eq('requester_id', uid)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
    outgoing.value = await hydrate(data ?? [], 'recipient_id')
  }

  async function loadAll(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) {
      incoming.value = []
      outgoing.value = []
      loadedFor = null
      return
    }
    loading.value = true
    try {
      await Promise.all([loadIncoming(), loadOutgoing()])
      loadedFor = uid
    } finally {
      loading.value = false
    }
  }

  /** Load once per signed-in account. Several surfaces need this state — the
   *  Requests tab, the profile hero's Connect button — and none of them is the
   *  designated owner, so each calls this and only the first one fetches. */
  async function ensureLoaded(): Promise<void> {
    const uid = auth.userId.value
    if (!uid || loadedFor === uid || loading.value) return
    await loadAll()
  }

  /** Send the ask. Note and email are both optional; blank strings are stored
   *  as null rather than empty text, so "shared nothing" reads as nothing. */
  async function send(
    recipientId: string,
    options: { note?: string, email?: string } = {}
  ): Promise<{ id?: string, error?: ConnectionRequestError }> {
    if (!auth.userId.value) return { error: 'notSignedIn' }
    const note = options.note?.trim() || null
    const email = options.email?.trim().toLowerCase() || null
    if (note && note.length > CONNECTION_NOTE_MAX) return { error: 'noteTooLong' }

    const { data, error } = await supabase.rpc('send_connection_request', {
      p_recipient: recipientId,
      p_note: note,
      p_email: email
    })
    if (error) return { error: toError(error.message) }
    await loadOutgoing()
    return { id: (data as string | null) ?? undefined }
  }

  /** Accept or decline. Accepting inserts BOTH follows server-side, so the pair
   *  becomes contacts and DMs open in both directions — the caller only has to
   *  refresh whatever relation lists it renders. */
  async function respond(
    request: ConnectionRequest,
    accept: boolean
  ): Promise<{ error?: ConnectionRequestError }> {
    if (!auth.userId.value) return { error: 'notSignedIn' }
    if (isBusy(request.id)) return {}
    setBusy(request.id, true)
    try {
      const { error } = await supabase.rpc('respond_connection_request', {
        p_request: request.id,
        p_accept: accept
      })
      if (error) {
        // Gone or already answered from another device: drop the stale card so
        // the list matches the server instead of offering a dead button.
        if (['notFound', 'alreadyAnswered'].includes(toError(error.message))) {
          incoming.value = incoming.value.filter((row) => row.id !== request.id)
        }
        return { error: toError(error.message) }
      }
      incoming.value = incoming.value.filter((row) => row.id !== request.id)
      return {}
    } finally {
      setBusy(request.id, false)
    }
  }

  /** Withdraw an ask the viewer sent. */
  async function cancel(request: ConnectionRequest): Promise<{ error?: ConnectionRequestError }> {
    if (!auth.userId.value) return { error: 'notSignedIn' }
    if (isBusy(request.id)) return {}
    setBusy(request.id, true)
    try {
      const { error } = await supabase.rpc('cancel_connection_request', { p_request: request.id })
      if (error && !['notFound', 'alreadyAnswered'].includes(toError(error.message))) {
        return { error: toError(error.message) }
      }
      outgoing.value = outgoing.value.filter((row) => row.id !== request.id)
      return {}
    } finally {
      setBusy(request.id, false)
    }
  }

  /** The viewer's live ask toward one profile, if any — what the hero's Connect
   *  button reads to become "Requested". */
  function outgoingTo(profileId: string | null | undefined): ConnectionRequest | null {
    if (!profileId) return null
    return outgoing.value.find((row) => row.recipient_id === profileId) ?? null
  }

  /** A pending ask FROM one profile, so a hero can offer Accept instead of
   *  inviting the viewer to send a duplicate in the other direction. */
  function incomingFrom(profileId: string | null | undefined): ConnectionRequest | null {
    if (!profileId) return null
    return incoming.value.find((row) => row.requester_id === profileId) ?? null
  }

  function stopRealtime(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
    channelFor = null
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    const uid = auth.userId.value
    if (!uid) return
    // Already listening for this account: tearing the channel down and building
    // an identical one would only drop events in the gap.
    if (channel && channelFor === uid) return
    stopRealtime()
    channelFor = uid
    channel = supabase
      .channel(`connection-requests-${++channelSeq}`)
      // Someone asked to connect, or withdrew — the inbox list shifts.
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_connection_requests', filter: `recipient_id=eq.${uid}` },
        () => { void loadIncoming() }
      )
      // Our own ask was answered — it leaves the pending outgoing list.
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_connection_requests', filter: `requester_id=eq.${uid}` },
        () => { void loadOutgoing() }
      )
      .subscribe()
  }

  return {
    incoming,
    outgoing,
    incomingCount,
    loading,
    busyIds,
    isBusy,
    loadAll,
    ensureLoaded,
    loadIncoming,
    loadOutgoing,
    send,
    respond,
    cancel,
    outgoingTo,
    incomingFrom,
    startRealtime,
    stopRealtime
  }
}

/** Keep the shared store loaded and live for as long as THIS component is
 *  mounted, without stealing the channel from the others that also want it.
 *
 *  Every surface that reads the store calls this instead of driving
 *  start/stopRealtime itself: the profile peek closing over an open Requests
 *  tab used to take the tab's live updates with it, because the last stop wins
 *  when the channel is shared and the lifecycle isn't counted. */
export function useConnectionRequestsLive(): void {
  const store = useConnectionRequests()
  const auth = useAuth()
  let counted = false

  // Auth can settle after mount (cloud boot), so subscribe on the id, not on
  // the mount — an account that arrives late still gets its channel.
  watch(() => auth.userId.value, (uid) => {
    if (!uid) return
    void store.ensureLoaded()
    store.startRealtime()
  }, { immediate: true })

  onMounted(() => {
    liveConsumers++
    counted = true
  })

  onBeforeUnmount(() => {
    if (!counted) return
    counted = false
    liveConsumers = Math.max(0, liveConsumers - 1)
    if (!liveConsumers) store.stopRealtime()
  })
}
