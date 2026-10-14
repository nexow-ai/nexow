// Inbound sharing: the state behind /share, the Web Share Target landing route.
//
// A share arrives as a plain GET — /share?url=…&title=…&text=… — from the
// Android/desktop share sheet (manifest.share_target), an iOS Shortcut, a
// bookmarklet, or a pasted link. Two things have to survive from there:
//
//  1. Sign-in. A signed-out share must not be lost. The payload is stashed in
//     sessionStorage, because the OAuth round trip returns to the same PATH but
//     drops the query (see useAuth.signInWithOAuth), and email confirmation
//     lands on '/' entirely — resumePendingShare() carries that case back.
//  2. The target board. Remembering the last one turns the flow into share →
//     tap → done, which is the whole point of the feature.

import { firstUrlIn } from '~/utils/community/boardLink'

export interface SharePayload {
  url: string
  title?: string
  text?: string
}

const PENDING_KEY = 'nexow-share-pending'
const LAST_BOARD_KEY = 'nexow-share-last-board'
/**
 * How long a stashed share waits for the sign-in round trip it was stashed for. Every
 * share is stashed (share.vue), but only a successful save clears it — leave /share any
 * other way (dismiss, Back, not signed in yet) and the payload sat in sessionStorage for
 * the life of the tab, so each LATER ready boot on '/' (a reload, an account switch)
 * bounced the freshly mounted dashboard back to /share. An OAuth or email-confirmation
 * round trip takes minutes at most; anything older is a share nobody is coming back for.
 */
const PENDING_TTL_MS = 30 * 60 * 1000

/** Build a payload from share-target query params. Android share sheets very
 *  often send the link inside `text` and leave `url` empty, so both are mined. */
export function sharePayloadFromQuery(query: Record<string, unknown>): SharePayload | null {
  const str = (value: unknown): string | undefined => {
    const raw = Array.isArray(value) ? value[0] : value
    return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
  }
  const title = str(query.title)
  const text = str(query.text)
  const url = firstUrlIn(str(query.url)) ?? firstUrlIn(text) ?? firstUrlIn(title)
  if (!url) return null
  return {
    url,
    ...(title && title !== url ? { title } : {}),
    ...(text && text !== url ? { text } : {})
  }
}

export function useShareTarget() {
  // Bound at setup time: resumePendingShare runs from a watcher, which is past
  // the window where useRoute() can reach the Nuxt instance.
  const route = useRoute()

  function stashPending(payload: SharePayload): void {
    if (!import.meta.client) return
    try {
      sessionStorage.setItem(PENDING_KEY, JSON.stringify({ ...payload, at: Date.now() }))
    } catch {
      // Private-browsing quota errors just mean no resume after sign-in.
    }
  }

  function readPending(): SharePayload | null {
    if (!import.meta.client) return null
    try {
      const raw = sessionStorage.getItem(PENDING_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw) as (Partial<SharePayload> & { at?: unknown }) | null
      if (!parsed || typeof parsed.url !== 'string' || !parsed.url) return null
      // Expired — or written by a build that did not timestamp it, which is by definition
      // older than this change. A timestamp in the future (clock skew, a corrupted
      // stash) has a negative age, and `age > TTL` would keep it forever. Dropped for
      // good so it cannot bounce a later boot either.
      const stamped = typeof parsed.at === 'number' && Number.isFinite(parsed.at)
      const age = stamped ? Date.now() - (parsed.at as number) : Infinity
      if (!stamped || age < 0 || age > PENDING_TTL_MS) {
        sessionStorage.removeItem(PENDING_KEY)
        return null
      }
      const { at: _at, ...payload } = parsed
      return payload as SharePayload
    } catch {
      return null
    }
  }

  function clearPending(): void {
    if (!import.meta.client) return
    try {
      sessionStorage.removeItem(PENDING_KEY)
    } catch {
      // ignore
    }
  }

  function lastBoardId(): string | null {
    if (!import.meta.client) return null
    try {
      return localStorage.getItem(LAST_BOARD_KEY)
    } catch {
      return null
    }
  }

  function rememberBoard(boardId: string): void {
    if (!import.meta.client) return
    try {
      localStorage.setItem(LAST_BOARD_KEY, boardId)
    } catch {
      // ignore
    }
  }

  /** Hand a share that got stranded elsewhere (email-confirmation links always
   *  land on '/') back to the share route. Safe to call on every boot. */
  async function resumePendingShare(): Promise<boolean> {
    if (!import.meta.client) return false
    const pending = readPending()
    if (!pending) return false
    if (route.path === '/share') return false
    await navigateTo('/share')
    return true
  }

  return { stashPending, readPending, clearPending, lastBoardId, rememberBoard, resumePendingShare }
}
