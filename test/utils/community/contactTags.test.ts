// The contact-tag registry: the slug set the DB stores, plus the icon, colour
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
  CONTACT_TAGS,
  contactTagIcon,
  contactTagLabel,
  contactTagLabelKey,
  contactTagStyle,
  isContactTag,
  isContactTagSlug,
  sortContactTags
} from '~/utils/community/contactTags'

/** The identity translator: proves the caller's `t` is what produces a label. */
const echo = (key: string) => key

describe('contact tag registry', () => {
  it('leads with friend — the tag the whole feature is named after', () => {
    expect(CONTACT_TAGS[0]).toBe('friend')
  })

  it('gives every tag its OWN icon, not just its own colour', () => {
    const icons = CONTACT_TAGS.map((tag) => contactTagStyle(tag).icon)
    expect(new Set(icons).size).toBe(CONTACT_TAGS.length)

    const dots = CONTACT_TAGS.map((tag) => contactTagStyle(tag).dot)
    expect(new Set(dots).size).toBe(CONTACT_TAGS.length)
  })

  it('styles every tag on all four channels, with a dark variant on the tinted ones', () => {
    for (const tag of CONTACT_TAGS) {
      const style = contactTagStyle(tag)
      expect(style.icon).toMatch(/^i-lucide-/)
      expect(style.dot).toMatch(/^bg-/)
      expect(style.tint).toContain('dark:')
      expect(style.text).toContain('dark:')
    }
  })

  it('falls back to a neutral tag icon for a slug it has never heard of', () => {
    // An older or newer client's tag. It must still render — a label the viewer
    // set is never allowed to silently vanish.
    expect(isContactTag('neighbour')).toBe(false)
    expect(contactTagIcon('neighbour')).toBe('i-lucide-tag')
    expect(contactTagStyle('neighbour').dot).toBe('bg-neutral-400')
    // And it reads as itself rather than as an empty string.
    expect(contactTagLabel('neighbour', echo)).toBe('neighbour')
  })

  it('translates known tags through the caller\'s t, so the util stays Nuxt-free', () => {
    expect(contactTagLabelKey('friend')).toBe('community.contactTags.names.friend')
    expect(contactTagLabel('friend', echo)).toBe('community.contactTags.names.friend')
    expect(contactTagLabel('work', () => 'Trabajo')).toBe('Trabajo')
  })

  it('isContactTag rejects non-strings instead of throwing on them', () => {
    expect(isContactTag('friend')).toBe(true)
    expect(isContactTag(undefined)).toBe(false)
    expect(isContactTag(null)).toBe(false)
    expect(isContactTag(7)).toBe(false)
    expect(isContactTag({ tag: 'friend' })).toBe(false)
  })

  it('mirrors the 0105 slug constraint exactly — lowercase, no leading digit, ≤24 chars', () => {
    // Accepted by `tag ~ '^[a-z][a-z0-9_]{0,23}$'`.
    expect(isContactTagSlug('friend')).toBe(true)
    expect(isContactTagSlug('close_friend')).toBe(true)
    expect(isContactTagSlug('a')).toBe(true)
    expect(isContactTagSlug('a'.repeat(24))).toBe(true)

    // Refused there, so refused here — before the round trip.
    expect(isContactTagSlug('a'.repeat(25))).toBe(false)
    expect(isContactTagSlug('Friend')).toBe(false)
    expect(isContactTagSlug('1friend')).toBe(false)
    expect(isContactTagSlug('_friend')).toBe(false)
    expect(isContactTagSlug('best friend')).toBe(false)
    expect(isContactTagSlug('friend-of-mine')).toBe(false)
    expect(isContactTagSlug('')).toBe(false)
    // A newline can't sneak a second line past an anchored regex.
    expect(isContactTagSlug('friend\ndrop')).toBe(false)
  })

  it('every registry slug satisfies the constraint it will be stored under', () => {
    for (const tag of CONTACT_TAGS) expect(isContactTagSlug(tag)).toBe(true)
  })

  it('sorts by registry order first and unknown slugs alphabetically after', () => {
    expect(sortContactTags(['work', 'friend', 'family'])).toEqual(['friend', 'family', 'work'])
    expect(sortContactTags(['zeta', 'work', 'alpha', 'friend']))
      .toEqual(['friend', 'work', 'alpha', 'zeta'])
  })

  it('sorting copies rather than reordering the caller\'s array', () => {
    const input = ['work', 'friend']
    const sorted = sortContactTags(input)

    expect(sorted).not.toBe(input)
    expect(input).toEqual(['work', 'friend'])
  })
})
