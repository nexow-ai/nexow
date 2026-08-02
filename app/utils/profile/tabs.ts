// The profile's tab set — shared by every surface that renders a profile: the
// public /<username> page, the Community panel's You tab and its profile peek.
// One list, one vocabulary, so a deep link, a peek and the page all agree on
// what "boards" or "replies" means.
//
// The first seven are PUBLIC (anyone looking at the profile gets them, subject
// to the profile actually having boards/dashboards). The last three are OWNER
// surfaces with no public equivalent — they only ever appear on your own
// profile inside the app.

export const PUBLIC_PROFILE_TABS = [
  'posts',
  'widgets',
  'activity',
  'dashboards',
  'boards',
  'replies',
  'likes'
] as const

// 'badges' is the trophy case: reputation is computed from data only the owner
// can read, so it can never be one of the public tabs above.
export const OWNER_PROFILE_TABS = ['inbox', 'requests', 'saved', 'badges'] as const

export type PublicProfileTab = (typeof PUBLIC_PROFILE_TABS)[number]
export type OwnerProfileTab = (typeof OWNER_PROFILE_TABS)[number]
export type ProfileTab = PublicProfileTab | OwnerProfileTab

const PUBLIC_SET = new Set<string>(PUBLIC_PROFILE_TABS)
const ALL_SET = new Set<string>([...PUBLIC_PROFILE_TABS, ...OWNER_PROFILE_TABS])

/** Narrow a query-string / deep-link value to a tab id (null when unknown). */
export function asProfileTab(raw: unknown, opts?: { owner?: boolean }): ProfileTab | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return null
  const allowed = opts?.owner ? ALL_SET : PUBLIC_SET
  return allowed.has(value) ? (value as ProfileTab) : null
}
