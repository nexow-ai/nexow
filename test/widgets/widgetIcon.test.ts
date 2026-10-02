// @vitest-environment node
//
// A widget's chosen icon (app/widgets/widgetIcon.ts): the head/entry contract shared
// with the mobile app, and the one place an untrusted replicated value becomes an
// <img src>. The refusals are the point — a `javascript:` or `data:` value written by
// any client must never reach a row, and a newer client's unknown kind must still
// show its picture rather than vanish.

import { describe, it, expect } from 'vitest'
import {
  collectWidgetIcons,
  newerWidgetIcon,
  parseWidgetIcon,
  widgetIconUrl,
  type WidgetIconSpec
} from '~/widgets/widgetIcon'
import { applyLibraryHistoryPatch } from '~/widgets/db/libraryMerge'
import type { LibraryEntry } from '~/widgets/db'

const URL_A = 'https://x.supabase.co/storage/v1/object/public/profile-posts/u1/widget-icons/w1-1.jpg'
const URL_B = 'https://x.supabase.co/storage/v1/object/public/profile-posts/u1/widget-icons/w1-2.png'

describe('parseWidgetIcon', () => {
  it('reads the three kinds the phone writes', () => {
    expect(parseWidgetIcon({ kind: 'image', url: URL_A, updatedAt: 3 })).toEqual({ kind: 'image', url: URL_A, updatedAt: 3 })
    expect(parseWidgetIcon({ kind: 'emoji', url: URL_A, emoji: '📈', background: '#0d9488' })).toEqual({
      kind: 'emoji',
      url: URL_A,
      emoji: '📈',
      background: '#0D9488'
    })
    expect(parseWidgetIcon({ kind: 'glyph', url: URL_A, glyph: 'trending-up', background: '#111827' })).toEqual({
      kind: 'glyph',
      url: URL_A,
      glyph: 'trending-up',
      background: '#111827'
    })
  })

  it('keeps only the fields that belong to the kind', () => {
    expect(parseWidgetIcon({ kind: 'image', url: URL_A, emoji: '📈', background: '#000000' })).toEqual({ kind: 'image', url: URL_A })
    expect(parseWidgetIcon({ kind: 'glyph', url: URL_A, glyph: 'Not A Name!' })).toEqual({ kind: 'glyph', url: URL_A })
    expect(parseWidgetIcon({ kind: 'emoji', url: URL_A, background: 'red' })).toEqual({ kind: 'emoji', url: URL_A })
  })

  it('refuses anything that is not an https picture', () => {
    for (const raw of [
      null,
      undefined,
      '📈',
      [URL_A],
      {},
      { kind: 'emoji', emoji: '📈' },
      { url: 'http://example.com/a.jpg' },
      { url: 'javascript:alert(1)' },
      { url: 'data:image/png;base64,AAAA' },
      { url: 'not a url' },
      { url: `https://example.com/${'a'.repeat(1200)}` }
    ]) {
      expect(parseWidgetIcon(raw)).toBeNull()
      expect(widgetIconUrl(raw)).toBeNull()
    }
  })

  it('shows the picture of a kind it does not know yet', () => {
    expect(parseWidgetIcon({ kind: 'sticker', url: URL_A })).toEqual({ kind: 'image', url: URL_A })
  })
})

describe('collectWidgetIcons', () => {
  it('maps every id with a valid icon to its picture, and nothing else', () => {
    expect(
      collectWidgetIcons([
        { id: 'w1', icon: { kind: 'image', url: URL_A } },
        { id: 'w2' },
        { id: 'w3', icon: { url: 'javascript:alert(1)' } },
        { id: '', icon: { kind: 'image', url: URL_B } }
      ])
    ).toEqual({ w1: URL_A })
  })
})

describe('newerWidgetIcon', () => {
  const old: WidgetIconSpec = { kind: 'image', url: URL_A, updatedAt: 1 }
  const fresh: WidgetIconSpec = { kind: 'emoji', url: URL_B, emoji: '🚀', background: '#4F46E5', updatedAt: 2 }

  it('takes an icon where there was none, and the later of two', () => {
    expect(newerWidgetIcon(undefined, old)).toEqual(old)
    expect(newerWidgetIcon(old, fresh)).toEqual(fresh)
    expect(newerWidgetIcon(fresh, old)).toBe(fresh)
  })

  it('keeps what is there when the incoming one is no icon at all', () => {
    expect(newerWidgetIcon(old, undefined)).toBe(old)
    expect(newerWidgetIcon(old, { url: 'javascript:x' } as unknown as WidgetIconSpec)).toBe(old)
  })
})

describe('archiving a re-iconed widget onto its library entry', () => {
  const entry: LibraryEntry = {
    id: 'e1',
    title: 'EUR/USD',
    versions: [],
    activeVersionId: null,
    createdAt: 1,
    updatedAt: 1,
    icon: { kind: 'image', url: URL_A, updatedAt: 1 }
  }

  it('carries the newer choice into the entry', () => {
    const merged = applyLibraryHistoryPatch(entry, { icon: { kind: 'image', url: URL_B, updatedAt: 5 } })
    expect(merged?.icon?.url).toBe(URL_B)
  })

  it('writes nothing when the icon is the same one', () => {
    expect(applyLibraryHistoryPatch(entry, { icon: { kind: 'image', url: URL_A, updatedAt: 1 } })).toBeNull()
  })
})
