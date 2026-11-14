// The @nexow reply states of one post, live.
//
// `nexow_replies` (0176) holds one job per mention. RLS already shapes what this
// viewer gets: every reader sees queued / running / done ("Nexow is writing…"),
// and only the person who asked sees a failure. The thread itself refreshes on its
// own comments channel when the reply lands, so this only drives the badges.
//
// Live only while something is being written: a thread with nothing in flight opens
// no Realtime channel and runs no poll. A job appears through load() — after the
// viewer's own send (afterSend), or when the thread's comments channel brings in
// someone else's "@nexow …" (CommunityComments calls load()) — and the channel
// stays open until it settles.

import { computed, onBeforeUnmount, ref, type InjectionKey } from 'vue'
import type { Database } from '~/types/database.types'
import { mentionsNexow } from '~/utils/community/nexowMention'

export type NexowReplyRow = Pick<
  Database['public']['Tables']['nexow_replies']['Row'],
  'id' | 'post_id' | 'source_comment_id' | 'requester_id' | 'status' | 'error_code' | 'manual_retries' | 'reply_comment_id' | 'created_at'
>

/** What a thread shows under the message that asked. */
export type NexowReplyView =
  | { kind: 'writing' }
  | { kind: 'failed'; code: string; canRetry: boolean }

const COLUMNS = 'id, post_id, source_comment_id, requester_id, status, error_code, manual_retries, reply_comment_id, created_at'

/** Error codes the retry RPC accepts (retry_nexow_reply), at most twice per job. */
const RETRYABLE = new Set(['timeout', 'unavailable', 'busy', 'insufficient_credits'])

/** A job "writing" for longer than this is stale for this viewer: its failure is
 *  hidden from anyone but the requester by RLS, so Realtime never tells them. */
export const NEXOW_WRITING_STALE_MS = 3 * 60_000

/** A job @nexow is still on (every reader sees this state). */
export function isWriting(row: Pick<NexowReplyRow, 'status'>): boolean {
  return row.status === 'queued' || row.status === 'running'
}

/** Pure: the badge for one job, for this viewer (null = show nothing). */
export function nexowReplyView(row: NexowReplyRow | undefined, viewerId: string | null, now = Date.now()): NexowReplyView | null {
  if (!row) return null
  if (isWriting(row)) {
    return now - Date.parse(row.created_at) < NEXOW_WRITING_STALE_MS ? { kind: 'writing' } : null
  }
  if (row.requester_id !== viewerId) return null
  if (row.status === 'error' || (row.status === 'skipped' && row.error_code === 'not_public')) {
    const code = row.error_code ?? 'unavailable'
    return { kind: 'failed', code, canRetry: row.status === 'error' && RETRYABLE.has(code) && row.manual_retries < 2 }
  }
  return null
}

let channelSeq = 0

export function useNexowReplies(postId: string) {
  const supabase = useSupabaseClient<Database>()
  const rows = ref<Map<string, NexowReplyRow>>(new Map())
  let channel: ReturnType<typeof supabase.channel> | null = null
  let poll: ReturnType<typeof setInterval> | null = null
  /** start() was called and stop() not yet: the thread is on screen. */
  let active = false

  /** Some job of this post is queued or running. */
  const writing = computed(() => [...rows.value.values()].some(isWriting))

  /** Open the channel and the poll while something is being written, close both
   *  when nothing is. The poll re-reads every few seconds because a failure the
   *  viewer may not see never arrives over Realtime (RLS filters it out). */
  function syncLive() {
    if (writing.value && active && import.meta.client) {
      poll ??= setInterval(() => { void load() }, 8000)
      if (!channel) openChannel()
    } else {
      closeLive()
    }
  }

  function closeLive() {
    if (poll) {
      clearInterval(poll)
      poll = null
    }
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function openChannel() {
    channel = supabase
      .channel(`nexow-replies-${postId}-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'nexow_replies', filter: `post_id=eq.${postId}` },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            void load()
            return
          }
          upsert(payload.new as NexowReplyRow)
        }
      )
      .subscribe()
  }

  /** Rows keyed by source comment id; the post-body mention keys on ''. */
  function keyOf(row: Pick<NexowReplyRow, 'source_comment_id'>): string {
    return row.source_comment_id ?? ''
  }

  function upsert(row: NexowReplyRow) {
    const next = new Map(rows.value)
    next.set(keyOf(row), row)
    rows.value = next
    syncLive()
  }

  async function load(): Promise<void> {
    const { data, error } = await supabase.from('nexow_replies').select(COLUMNS).eq('post_id', postId)
    if (error) return // the table is not there yet (migration pending): no badges
    const next = new Map<string, NexowReplyRow>()
    for (const row of (data ?? []) as NexowReplyRow[]) next.set(keyOf(row), row)
    rows.value = next
    syncLive()
  }

  function forComment(commentId: string | null): NexowReplyRow | undefined {
    return rows.value.get(commentId ?? '')
  }

  /** Ask the server to start the reply now instead of on the next sweep. Best effort. */
  async function kick(target: { commentId?: string | null; postId?: string | null }): Promise<void> {
    try {
      await $fetch('/api/nexow/replies/kick', { method: 'POST', body: target })
    } catch {
      // The per-minute sweep picks the job up anyway.
    }
    void load()
  }

  /** After a successful send: kick when the text called @nexow. */
  async function afterSend(text: string, target: { commentId?: string | null; postId?: string | null }): Promise<void> {
    if (!mentionsNexow(text)) return
    // The trigger files the job in the same transaction as the insert.
    await load()
    await kick(target)
  }

  async function retry(row: NexowReplyRow): Promise<boolean> {
    const { data, error } = await supabase.rpc('retry_nexow_reply', { p_id: row.id })
    if (error || data !== true) return false
    upsert({ ...row, status: 'queued', error_code: null, manual_retries: row.manual_retries + 1 })
    await kick({ commentId: row.source_comment_id, postId: row.source_comment_id ? null : row.post_id })
    return true
  }

  /** The thread is on screen: go live whenever a job is in flight. */
  function start() {
    active = true
    syncLive()
  }

  function stop() {
    active = false
    closeLive()
  }

  onBeforeUnmount(stop)

  return { rows, writing, load, forComment, kick, afterSend, retry, start, stop }
}

/** What a comment node reads from its thread (provide/inject: the tree is recursive). */
export interface NexowRepliesContext {
  view: (commentId: string | null) => NexowReplyView | null
  retry: (commentId: string | null) => Promise<void>
}

export const NEXOW_REPLIES_KEY: InjectionKey<NexowRepliesContext> = Symbol('nexow-replies')
