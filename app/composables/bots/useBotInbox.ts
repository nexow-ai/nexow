// The alert inbox: the "where do I receive it" surface for bots whose
// delivery is `notify`. Holds recent notify-signals (loaded once + appended live by
// the Realtime bridge in useBotSignals), with a client-side last-seen marker
// for the unread count. Bus-delivery signals never land here — they go to widgets.
//
// Backed by useState so the bridge (started in a plugin) and the UI share one list.

import type { Database } from '~/types/database.types'

export interface InboxSignal {
  id: string
  botId: string
  topic: string
  payload: Record<string, unknown>
  /** unix ms */
  createdAt: number
}

const SEEN_KEY = 'nexow-inbox-seen'
const MAX_INBOX = 200

function readSeen(): number {
  if (!import.meta.client) return 0
  const v = Number(localStorage.getItem(SEEN_KEY))
  return Number.isFinite(v) ? v : 0
}

export function useBotInbox() {
  const supabase = useSupabaseClient<Database>()
  const user = useSupabaseUser()

  const signals = useState<InboxSignal[]>('bot-inbox', () => [])
  const lastSeen = useState<number>('bot-inbox-seen', () => readSeen())
  const loaded = useState<boolean>('bot-inbox-loaded', () => false)

  const unread = computed(() => signals.value.reduce((n, s) => n + (s.createdAt > lastSeen.value ? 1 : 0), 0))

  async function load() {
    if (!user.value) {
      signals.value = []
      loaded.value = true
      return
    }
    const { data } = await supabase
      .from('bot_signals')
      .select('id, bot_id, topic, payload, created_at')
      .eq('delivery', 'notify')
      .order('created_at', { ascending: false })
      .limit(100)
    if (data) {
      signals.value = data.map((r) => ({
        id: r.id,
        botId: r.bot_id,
        topic: r.topic,
        payload: (r.payload ?? {}) as Record<string, unknown>,
        createdAt: new Date(r.created_at).getTime()
      }))
    }
    loaded.value = true
  }

  /** Append a live signal (from the Realtime bridge), de-duped by id. */
  function add(sig: InboxSignal) {
    if (signals.value.some((s) => s.id === sig.id)) return
    signals.value = [sig, ...signals.value].slice(0, MAX_INBOX)
  }

  /** Mark everything currently in the inbox as read. */
  function markSeen() {
    lastSeen.value = Date.now()
    if (import.meta.client) {
      try { localStorage.setItem(SEEN_KEY, String(lastSeen.value)) } catch { /* private mode / quota */ }
    }
  }

  return { signals, unread, loaded, lastSeen, load, add, markSeen }
}
