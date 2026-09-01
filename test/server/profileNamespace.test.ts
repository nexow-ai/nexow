// @vitest-environment node
//
// The `/<username>/…` namespace guard. Two public routes hang off it (the widget
// data feed and the widget API), and both decide whether to touch the database
// from these predicates alone — so what is tested here is not string handling but
// a boundary:
//
//   * a first segment the APP serves can never resolve to a profile, however
//     valid it looks as a username;
//   * the reserved list actually covers the app's real route table, checked
//     against app/pages rather than against a copy of the list;
//   * normalization matches how usernames are stored (lowercase, `@`-less), so a
//     pasted handle resolves and a case variant cannot address a second identity.

import { describe, it, expect } from 'vitest'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  RESERVED_USERNAMES,
  USERNAME_RE,
  SLUG_RE,
  isServableUsername,
  isSlug,
  normalizeUsername
} from '~~/server/utils/profileNamespace'

describe('normalizeUsername', () => {
  it('strips a pasted @ handle, trims and lowercases', () => {
    expect(normalizeUsername('  @Alice  ')).toBe('alice')
    expect(normalizeUsername('BOB_99')).toBe('bob_99')
  })

  it('is total over junk input', () => {
    expect(normalizeUsername(undefined)).toBe('')
    expect(normalizeUsername(null)).toBe('')
    expect(normalizeUsername(42)).toBe('42')
  })

  it('strips only ONE leading @, so `@@x` stays malformed rather than resolving', () => {
    expect(isServableUsername(normalizeUsername('@@alice'))).toBe(false)
  })
})

describe('USERNAME_RE', () => {
  it('mirrors the 0007 claim check: 3-24 of [a-z0-9_]', () => {
    expect(USERNAME_RE.test('abc')).toBe(true)
    expect(USERNAME_RE.test('a_9')).toBe(true)
    expect(USERNAME_RE.test('a'.repeat(24))).toBe(true)
    expect(USERNAME_RE.test('ab')).toBe(false)
    expect(USERNAME_RE.test('a'.repeat(25))).toBe(false)
    expect(USERNAME_RE.test('Alice')).toBe(false)
    expect(USERNAME_RE.test('a-b')).toBe(false)
    expect(USERNAME_RE.test('a.b')).toBe(false)
  })

  it('refuses a name carrying a path or query separator', () => {
    for (const bad of ['a/b', 'a?b', 'a#b', 'a%2f', '..']) {
      expect(USERNAME_RE.test(bad)).toBe(false)
    }
  })
})

describe('isServableUsername', () => {
  it('refuses every reserved segment even though each is a legal username', () => {
    for (const name of RESERVED_USERNAMES) {
      // Only the ones that COULD be claimed are interesting; the rest (`sw.js`)
      // are refused by the format check and belong to the list for documentation.
      if (!USERNAME_RE.test(name)) continue
      expect(USERNAME_RE.test(name)).toBe(true)
      expect(isServableUsername(name)).toBe(false)
    }
  })

  it('serves an ordinary username', () => {
    expect(isServableUsername('alice')).toBe(true)
    expect(isServableUsername('quantium_rock')).toBe(true)
  })
})

describe('the reserved list covers the real route table', () => {
  // The failure this prevents: someone adds `app/pages/settings.vue`, a user
  // called `settings` already exists, and `/settings/api/widgets/…` starts
  // resolving to their profile — or stops resolving to the page. Read from disk
  // rather than restated, so the test cannot drift the way a second list would.
  const pagesDir = join(process.cwd(), 'app/pages')

  const topLevelRoutes = readdirSync(pagesDir)
    .map((entry) => {
      const full = join(pagesDir, entry)
      const name = statSync(full).isDirectory() ? entry : entry.replace(/\.vue$/, '')
      return name
    })
    // `index` is `/`, and `[username]` is the namespace itself — neither is a
    // sibling that could be shadowed.
    .filter((name) => name !== 'index' && !name.startsWith('['))

  it('found the routes it is checking (guards against an empty sweep passing)', () => {
    expect(topLevelRoutes.length).toBeGreaterThan(3)
    expect(topLevelRoutes).toContain('docs')
  })

  it.each(topLevelRoutes)('reserves /%s', (route) => {
    expect(RESERVED_USERNAMES.has(route)).toBe(true)
  })

  it('reserves `api`, which is the namespace segment itself', () => {
    expect(RESERVED_USERNAMES.has('api')).toBe(true)
  })
})

describe('SLUG_RE / isSlug', () => {
  it('accepts lowercase kebab without edge dashes', () => {
    expect(isSlug('a')).toBe(true)
    expect(isSlug('btc-tracker')).toBe(true)
    expect(isSlug('v2-quotes-eur')).toBe(true)
  })

  it('refuses uppercase, edge dashes, dots, slashes and traversal', () => {
    for (const bad of ['A', '-a', 'a-', 'a.b', 'a/b', '..', '', 'a b', 'a_b']) {
      expect(isSlug(bad)).toBe(false)
    }
  })

  it('refuses a non-string', () => {
    expect(isSlug(undefined)).toBe(false)
    expect(isSlug(7)).toBe(false)
  })

  it('caps length at 64, matching widget_data_endpoints_slug_shape', () => {
    expect(SLUG_RE.test('a'.repeat(64))).toBe(true)
    expect(SLUG_RE.test('a'.repeat(65))).toBe(false)
  })
})
