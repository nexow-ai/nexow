// Friend tags — the private labels a viewer puts on their own friends.
//
// The graph derives three rungs on its own: follower, following, and friend
// (both). What it cannot derive is WHICH KIND of friend — two people following
// each other says nothing about whether they are family, coworkers or the person
// you'd text on a Saturday. That is what a tag is for: chosen rather than
// computed, owned by the tagger, readable only by them (see
// 0105_contact_tags.sql, written before the relation was named friend).
//
// This file is the whole registry: the slug stored in the DB, plus the icon and
// colour that make each tag recognisable at a glance and the label key that
// makes it readable in any language. The DB deliberately does NOT constrain the
// slug set, so a tag is added here — icon, colour, i18n leaf — and nowhere else.
//
// A slug that isn't in the registry (an older client's tag, or a newer one's)
// still renders: `friendTagStyle` falls back to a neutral tag icon rather than
// dropping the label, because a tag the viewer set must never silently vanish.

/** Registry order — how tags are offered in the menu and sorted in chip rows. */
export const FRIEND_TAGS = [
  'close',
  'family',
  'partner',
  'love',
  'work',
  'team',
  'school',
  'mentor',
  'favorite'
] as const

export type FriendTag = (typeof FRIEND_TAGS)[number]

export interface FriendTagStyle {
  /** Iconify name — the shape does the identifying work when colour can't. */
  icon: string
  /** Solid swatch (filter chips, menu leading dot). */
  dot: string
  /** Tinted icon surface, light + dark. */
  tint: string
  /** Text colour on a plain background. */
  text: string
}

// Colour AND icon both differ per tag: colour alone excludes anyone who can't
// separate amber from orange, and a row of identical tag icons in eight colours
// is exactly that failure. Every tint mirrors the CATALOG_FACET_COLORS shape
// used by the connections catalogue, so the two surfaces read as one system.
const STYLES: Record<FriendTag, FriendTagStyle> = {
  close: {
    icon: 'i-lucide-heart-handshake',
    dot: 'bg-emerald-500',
    tint: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
    text: 'text-emerald-600 dark:text-emerald-400'
  },
  family: {
    icon: 'i-lucide-house',
    dot: 'bg-amber-500',
    tint: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    text: 'text-amber-600 dark:text-amber-400'
  },
  partner: {
    icon: 'i-lucide-handshake',
    dot: 'bg-rose-500',
    tint: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
    text: 'text-rose-600 dark:text-rose-400'
  },
  love: {
    icon: 'i-lucide-heart',
    dot: 'bg-pink-500',
    tint: 'bg-pink-500/15 text-pink-600 dark:text-pink-400',
    text: 'text-pink-600 dark:text-pink-400'
  },
  work: {
    icon: 'i-lucide-briefcase',
    dot: 'bg-blue-500',
    tint: 'bg-blue-500/15 text-blue-600 dark:text-blue-400',
    text: 'text-blue-600 dark:text-blue-400'
  },
  team: {
    icon: 'i-lucide-users-round',
    dot: 'bg-cyan-500',
    tint: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400',
    text: 'text-cyan-600 dark:text-cyan-400'
  },
  school: {
    icon: 'i-lucide-graduation-cap',
    dot: 'bg-violet-500',
    tint: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
    text: 'text-violet-600 dark:text-violet-400'
  },
  mentor: {
    icon: 'i-lucide-compass',
    dot: 'bg-orange-500',
    tint: 'bg-orange-500/15 text-orange-600 dark:text-orange-400',
    text: 'text-orange-600 dark:text-orange-400'
  },
  favorite: {
    icon: 'i-lucide-star',
    dot: 'bg-yellow-500',
    tint: 'bg-yellow-500/15 text-yellow-600 dark:text-yellow-400',
    text: 'text-yellow-600 dark:text-yellow-400'
  }
}

/** What an unregistered slug looks like: still a tag, just not one we know. */
const UNKNOWN_STYLE: FriendTagStyle = {
  icon: 'i-lucide-tag',
  dot: 'bg-neutral-400',
  tint: 'bg-neutral-500/15 text-neutral-600 dark:text-neutral-300',
  text: 'text-muted'
}

const REGISTRY_ORDER = new Map(FRIEND_TAGS.map((tag, index) => [tag as string, index]))

export function isFriendTag(value: unknown): value is FriendTag {
  return typeof value === 'string' && REGISTRY_ORDER.has(value)
}

/** Mirrors profile_friend_tags_slug in 0105 — reject before the round trip. */
export function isFriendTagSlug(value: string): boolean {
  return /^[a-z][a-z0-9_]{0,23}$/.test(value)
}

export function friendTagStyle(tag: string): FriendTagStyle {
  return isFriendTag(tag) ? STYLES[tag] : UNKNOWN_STYLE
}

export function friendTagIcon(tag: string): string {
  return friendTagStyle(tag).icon
}

/**
 * i18n leaf for a tag name. Unknown slugs have no translation, so callers fall
 * back to the slug itself (see `friendTagLabel`).
 */
export function friendTagLabelKey(tag: FriendTag): string {
  return `community.friendTags.names.${tag}`
}

/**
 * Display label for any slug: translated when the tag is in the registry, the
 * raw slug otherwise. `translate` is the caller's `t` so this stays Nuxt-free.
 */
export function friendTagLabel(tag: string, translate: (key: string) => string): string {
  return isFriendTag(tag) ? translate(friendTagLabelKey(tag)) : tag
}

/** Registry order first (so Friend/`close` always leads), unknown slugs alphabetical after. */
export function sortFriendTags(tags: readonly string[]): string[] {
  return [...tags].sort((a, b) => {
    const ra = REGISTRY_ORDER.get(a) ?? Number.MAX_SAFE_INTEGER
    const rb = REGISTRY_ORDER.get(b) ?? Number.MAX_SAFE_INTEGER
    if (ra !== rb) return ra - rb
    return a.localeCompare(b)
  })
}
