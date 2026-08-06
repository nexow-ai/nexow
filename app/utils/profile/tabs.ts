// The profile's tab set — shared by every surface that renders a profile: the
// public /<username> page, Account → Profile and the Community panel's profile
// peek. One list, one vocabulary, so a deep link, a peek and the page all agree
// on what "boards" or "replies" means.
//
// Every tab here is PUBLIC — anyone looking at the profile gets them, subject
// to the profile actually having boards/dashboards. Account → Profile renders
// exactly this set (plus editing and board creation for the owner); the
// owner-only surfaces that used to live here (Inbox / Requests / Saved) moved
// to Account → Inbox, and Reputation / badges live in Account → Reputation.

export const PUBLIC_PROFILE_TABS = [
  'posts',
  'widgets',
  'activity',
  'dashboards',
  'boards',
  'replies',
  'likes'
] as const

export type ProfileTab = (typeof PUBLIC_PROFILE_TABS)[number]

const PUBLIC_SET = new Set<string>(PUBLIC_PROFILE_TABS)

/** Narrow a query-string / deep-link value to a tab id (null when unknown). */
export function asProfileTab(raw: unknown): ProfileTab | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return null
  return PUBLIC_SET.has(value) ? (value as ProfileTab) : null
}
