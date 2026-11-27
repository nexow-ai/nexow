// "Send to a friend or a group" — forward a post into the Messages threads.
//
// A forwarded post is an ordinary message carrying the post's public link (and the
// sender's optional note): every thread already renders a link as a preview card
// (ChatLinkCard), and /p/<id> unfurls to the post, so the recipient sees the post
// itself and taps through to it. No new message type, no schema change.
//
// Module-level state so any card (feed, profile, permalink, modal) opens the ONE picker
// mounted by the dock.
import { ref } from 'vue'
import type { Database } from '~/types/database.types'

export interface ForwardPayload {
  /** The post's public URL (publicPostUrl). */
  url: string
  /** A one-line preview of what is being sent, for the picker's header. */
  preview: string
}

export type ForwardTarget = { kind: 'friend', id: string } | { kind: 'group', id: string }

const open = ref(false)
const payload = ref<ForwardPayload | null>(null)

/** The message body: the note, then the link on its own line (so the card unfurls). */
export function forwardBody(url: string, note: string): string {
  const clean = note.trim()
  return clean ? `${clean}\n${url}` : url
}

export function useForwardPost() {
  const supabase = useSupabaseClient<Database>()

  function openForward(next: ForwardPayload) {
    payload.value = next
    open.value = true
  }

  /** Send to every target; resolves to how many landed and how many failed. */
  async function send(targets: readonly ForwardTarget[], note: string): Promise<{ sent: number, failed: number }> {
    const current = payload.value
    if (!current || !targets.length) return { sent: 0, failed: 0 }
    const body = forwardBody(current.url, note)
    // Bound: rpc reads `this.rest`, so it must be called on the client.
    const call = (fn: string, args: Record<string, unknown>) =>
      (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: unknown }>).call(supabase, fn, args)
    const results = await Promise.all(targets.map(async (target) => {
      const { error } = target.kind === 'friend'
        ? await call('send_direct_message', { p_recipient: target.id, p_body: body })
        : await call('send_dm_group_message', { p_group: target.id, p_body: body })
      return !error
    }))
    const sent = results.filter(Boolean).length
    return { sent, failed: results.length - sent }
  }

  return { open, payload, openForward, send }
}
