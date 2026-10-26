// @nexow on the client: who it is, when a draft calls it, and how the mention
// autocomplete pins it. The server side (the queue, the worker) lives in
// supabase/migrations/0176_nexow_replies.sql and server/utils/nexowReplies.ts.

export const NEXOW_USERNAME = 'nexow'

/** Same token rule as the queue trigger (private.mentions_nexow): an @handle whose
 *  name, trailing dots/dashes trimmed, is `nexow`. */
export function mentionsNexow(text: string | null | undefined): boolean {
  if (!text) return false
  for (const m of text.matchAll(/@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu)) {
    if (m[1]!.toLowerCase().replace(/[.-]+$/, '') === NEXOW_USERNAME) return true
  }
  return false
}

export interface PinnableProfile {
  id: string
  username: string | null
}

/**
 * Put @nexow first in a suggestion list while the typed query is a prefix of its
 * handle (works from `@n`, below search_profiles' two-character floor), without
 * listing it twice. Generic over the row shape the caller renders.
 */
export function pinNexow<T extends PinnableProfile>(query: string, rows: T[], nexow: T | null, limit = 6): T[] {
  const q = query.trim().toLowerCase()
  if (!nexow || !q || !NEXOW_USERNAME.startsWith(q)) return rows.slice(0, limit)
  return [nexow, ...rows.filter((r) => r.id !== nexow.id)].slice(0, limit)
}
