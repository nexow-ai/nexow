// The friend-tag registry: the slug set the DB stores, plus the icon, colour
// and label that make a tag recognisable.
//
// Two properties matter more than any single lookup here. The first is that the
// slug regex is a COPY of the check constraint in 0105 — if the two drift, the
// client either rejects a tag the server would accept or, worse, ships a write
// the server refuses at insert time. The second is that colour is never the only
// signal: every tag has to carry a distinct icon as well, because a row of
// identical tag glyphs in eight hues is exactly the accessibility failure the
// registry exists to avoid. Both are asserted structurally so adding a ninth tag
// can't quietly break them.

import { describe, it, expect } from 'vitest'
import {
  FRIEND_TAGS,
  friendTagIcon,
  friendTagLabel,
  friendTagLabelKey,
  friendTagStyle,
  isFriendTag,
  isFriendTagSlug,
  sortFriendTags
} from '~/utils/community/friendTags'

/** The identity translator: proves the caller's `t` is what produces a label. */
const echo = (key: string) => key

describe('friend tag registry', () => {
  it('leads with Close — first in the registry, whatever order the rows arrive in', () => {
    expect(FRIEND_TAGS[0]).toBe('close')
  })

  it('gives every tag its OWN icon, not just its own colour', () => {
    const icons = FRIEND_TAGS.map((tag) => friendTagStyle(tag).icon)
    expect(new Set(icons).size).toBe(FRIEND_TAGS.length)

    const dots = FRIEND_TAGS.map((tag) => friendTagStyle(tag).dot)
    expect(new Set(dots).size).toBe(FRIEND_TAGS.length)
  })

  it('styles every tag on all four channels, with a dark variant on the tinted ones', () => {
    for (const tag of FRIEND_TAGS) {
      const style = friendTagStyle(tag)
      expect(style.icon).toMatch(/^i-lucide-/)
      expect(style.dot).toMatch(/^bg-/)
      expect(style.tint).toContain('dark:')
      expect(style.text).toContain('dark:')
    }
  })

  it('falls back to a neutral tag icon for a slug it has never heard of', () => {
    // An older or newer client's tag. It must still render — a label the viewer
    // set is never allowed to silently vanish.
    expect(isFriendTag('neighbour')).toBe(false)
    expect(friendTagIcon('neighbour')).toBe('i-lucide-tag')
    expect(friendTagStyle('neighbour').dot).toBe('bg-neutral-400')
    // And it reads as itself rather than as an empty string.
    expect(friendTagLabel('neighbour', echo)).toBe('neighbour')
  })

  it('translates known tags through the caller\'s t, so the util stays Nuxt-free', () => {
    expect(friendTagLabelKey('close')).toBe('community.friendTags.names.close')
    expect(friendTagLabel('close', echo)).toBe('community.friendTags.names.close')
    expect(friendTagLabel('work', () => 'Trabajo')).toBe('Trabajo')
  })

  it('isFriendTag rejects non-strings instead of throwing on them', () => {
    expect(isFriendTag('close')).toBe(true)
    expect(isFriendTag(undefined)).toBe(false)
    expect(isFriendTag(null)).toBe(false)
    expect(isFriendTag(7)).toBe(false)
    expect(isFriendTag({ tag: 'friend' })).toBe(false)
  })

  it('mirrors the 0105 slug constraint exactly — lowercase, no leading digit, ≤24 chars', () => {
    // Accepted by `tag ~ '^[a-z][a-z0-9_]{0,23}$'`.
    expect(isFriendTagSlug('friend')).toBe(true)
    expect(isFriendTagSlug('close_friend')).toBe(true)
    expect(isFriendTagSlug('a')).toBe(true)
    expect(isFriendTagSlug('a'.repeat(24))).toBe(true)

    // Refused there, so refused here — before the round trip.
    expect(isFriendTagSlug('a'.repeat(25))).toBe(false)
    expect(isFriendTagSlug('Friend')).toBe(false)
    expect(isFriendTagSlug('1friend')).toBe(false)
    expect(isFriendTagSlug('_friend')).toBe(false)
    expect(isFriendTagSlug('best friend')).toBe(false)
    expect(isFriendTagSlug('friend-of-mine')).toBe(false)
    expect(isFriendTagSlug('')).toBe(false)
    // A newline can't sneak a second line past an anchored regex.
    expect(isFriendTagSlug('friend\ndrop')).toBe(false)
  })

  it('every registry slug satisfies the constraint it will be stored under', () => {
    for (const tag of FRIEND_TAGS) expect(isFriendTagSlug(tag)).toBe(true)
  })

  it('sorts by registry order first and unknown slugs alphabetically after', () => {
    expect(sortFriendTags(['work', 'close', 'family'])).toEqual(['close', 'family', 'work'])
    expect(sortFriendTags(['zeta', 'work', 'alpha', 'close']))
      .toEqual(['close', 'work', 'alpha', 'zeta'])
  })

  it('sorting copies rather than reordering the caller\'s array', () => {
    const input = ['work', 'close']
    const sorted = sortFriendTags(input)

    expect(sorted).not.toBe(input)
    expect(input).toEqual(['work', 'close'])
  })
})
