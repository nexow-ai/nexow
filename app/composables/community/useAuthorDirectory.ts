// WHO MADE THIS — resolving a commit's recorded author into a person you can act on.
//
// A widget's commits carry attribution as two denormalized strings: `authorId` and
// `authorUsername`, stamped at commit time and never re-resolved (see
// WidgetVersionProvenance). That is exactly right for HISTORY — a rename must not
// rewrite who wrote what — and useless for CONTACT: it has no avatar, and it says
// nothing about whether you know this person.
//
// So this is the join, done once and cached for the session: id → public profile,
// plus the relationship that decides which action a surface should offer.
//
// The relationship rules are the server's, mirrored:
//   · yourself      → no action at all
//   · they follow you  → you may DM them (public.can_dm: A may message B iff B
//                        follows A; contacts satisfy this both ways)
//   · anyone else   → a connection request is the only opener, unless one is already
//                     pending, in which case saying so beats offering it twice
//
// Profiles are cached module-level: a rail can name the same author on twenty
// commits, and every widget on a screen may share contributors.

import { canDm, type RelationPerson } from '~/composables/community/useCommunityContacts'
import type { MessagesPeer } from '~/composables/ui-chrome/useMessagesPopup'

/** What a surface needs to show an author and offer the right next step. */
export interface AuthorProfile {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

export type AuthorAction = 'none' | 'self' | 'dm' | 'connect' | 'pending'

const cache = ref<Record<string, AuthorProfile>>({})
/** Ids already fetched (including ones that resolved to nothing) — a deleted account
 *  must not be re-queried once per render forever. */
const resolved = new Set<string>()
let inFlight: Promise<void> | null = null
const pending = new Set<string>()

export function useAuthorDirectory() {
  const supabase = useSupabaseClient()
  const auth = useAuth()
  const contacts = useCommunityContacts()
  const requests = useConnectionRequests()
  const { openMessagesWith } = useMessagesPopup()
  const { openCommunityProfile } = useCommunity()

  /**
   * Queue ids for resolution and fetch them in ONE batch.
   *
   * Batched on a microtask rather than per-call because the natural caller is a
   * per-author component: twenty commits by three people would otherwise be twenty
   * queries for three rows.
   */
  async function resolve(ids: Iterable<string>): Promise<void> {
    if (!import.meta.client) return
    for (const id of ids) {
      if (id && !resolved.has(id)) pending.add(id)
    }
    if (!pending.size) return
    if (inFlight) return inFlight

    inFlight = (async () => {
      // Let the rest of this tick queue its ids before the query goes out.
      await Promise.resolve()
      const batch = [...pending]
      pending.clear()
      if (!batch.length) return
      try {
        const { data } = await supabase
          .from('profiles')
          .select('id, username, display_name, avatar_url')
          .in('id', batch)
        const next = { ...cache.value }
        for (const row of data ?? []) next[row.id] = row as AuthorProfile
        cache.value = next
      } catch {
        // A failed lookup leaves the author as the handle their commit recorded,
        // which is still a true statement about who wrote it.
      } finally {
        // Marked resolved either way: a miss is an answer (deleted account, or a
        // profile this viewer cannot see), and retrying it on every render is worse
        // than showing the recorded handle.
        for (const id of batch) resolved.add(id)
        inFlight = null
      }
      // Ids queued while the query was out.
      if (pending.size) void resolve([])
    })()
    return inFlight
  }

  /** The resolved profile, or null while it is unknown. */
  function profile(authorId?: string): AuthorProfile | null {
    return authorId ? cache.value[authorId] ?? null : null
  }

  /** The contact record for this person, when the viewer has one loaded. */
  function relation(authorId?: string): RelationPerson | null {
    if (!authorId) return null
    return contacts.contacts.value.find((p) => p.id === authorId)
      ?? contacts.followers.value.find((p) => p.id === authorId)
      ?? contacts.following.value.find((p) => p.id === authorId)
      ?? null
  }

  /**
   * Which action this author warrants. Deliberately answers 'none' for an author with
   * no id — a commit made signed-out or in privacy mode names nobody to contact, and
   * offering to message them would be an invitation to nowhere.
   */
  function action(authorId?: string): AuthorAction {
    if (!authorId) return 'none'
    if (!auth.isAuthenticated.value) return 'none'
    if (authorId === auth.userId.value) return 'self'
    const person = relation(authorId)
    if (person && canDm(person)) return 'dm'
    return requests.outgoingTo(authorId) ? 'pending' : 'connect'
  }

  /** Load what `action()` needs to be more than a guess. Safe to call repeatedly. */
  async function ensureRelations(): Promise<void> {
    if (!import.meta.client || !auth.isAuthenticated.value) return
    await Promise.all([
      contacts.contacts.value.length ? Promise.resolve() : contacts.loadContacts(),
      requests.ensureLoaded()
    ])
  }

  function openProfile(authorId?: string, fallbackUsername?: string | null): void {
    const username = profile(authorId)?.username ?? fallbackUsername ?? null
    if (username) openCommunityProfile(username)
  }

  function peerFor(authorId: string, fallbackUsername?: string | null): MessagesPeer {
    const p = profile(authorId)
    return {
      id: authorId,
      username: p?.username ?? fallbackUsername ?? null,
      display_name: p?.display_name ?? null,
      avatar_url: p?.avatar_url ?? null
    }
  }

  function dm(authorId: string, fallbackUsername?: string | null): void {
    openMessagesWith(peerFor(authorId, fallbackUsername))
  }

  /** Ask to connect. Returns the error key when the server refused, so the caller can
   *  say what happened instead of silently doing nothing. */
  async function connect(authorId: string): Promise<{ error?: string }> {
    const { error } = await requests.send(authorId)
    return error ? { error } : {}
  }

  return { cache, resolve, profile, relation, action, ensureRelations, openProfile, dm, connect }
}
