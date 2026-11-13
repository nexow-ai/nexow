// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { AUTO_ICON_BACKGROUNDS, iconChoiceOf, parseIconLine, parseIconPending } from '~/widgets/iconChoice'
import { NAME_AND_ICON_SYSTEM_PROMPT, parseIconFromReply, parseNameAndIcon, parseNameAndIconStrict } from '~/codegen/titleContract'
import { shouldUploadVersionThumb, versionThumbPath } from '~/widgets/versionThumbs'

// The first build names a widget and picks its icon in one call. The icon is a CHOICE from
// the editors' own lists (a symbol or an emoji on one of their colours) — anything else is
// refused whole, so a model answer can never put an arbitrary string where a picture goes.

describe('parseIconLine', () => {
  it('reads a glyph or an emoji on an offered colour', () => {
    expect(parseIconLine('icon: glyph trending-up #2563eb')).toEqual({ kind: 'glyph', glyph: 'trending-up', background: '#2563EB' })
    expect(parseIconLine('icon: emoji 📈 #DB2777')).toEqual({ kind: 'emoji', emoji: '📈', background: '#DB2777' })
    expect(parseIconLine('Icon = emoji 🇪🇸 #16A34A')).toMatchObject({ kind: 'emoji', emoji: '🇪🇸' })
  })

  it('refuses symbols, colours and "emoji" the editors do not offer', () => {
    expect(parseIconLine('icon: glyph skull #2563EB')).toBeNull()
    expect(parseIconLine('icon: glyph trending-up #123456')).toBeNull()
    // The greys exist for people choosing deliberately, not for a default.
    expect(parseIconLine('icon: glyph trending-up #F8FAFC')).toBeNull()
    expect(parseIconLine('icon: emoji hello #2563EB')).toBeNull()
    expect(parseIconLine('icon: emoji 📈x #2563EB')).toBeNull()
    expect(parseIconLine('trending-up')).toBeNull()
  })

  it('offers the model only saturated colours', () => {
    expect(AUTO_ICON_BACKGROUNDS).toHaveLength(10)
    expect(NAME_AND_ICON_SYSTEM_PROMPT).toContain('trending-up')
    expect(NAME_AND_ICON_SYSTEM_PROMPT).toContain('#2563EB')
  })
})

describe('parseNameAndIcon', () => {
  it('splits the title line from the icon line, in either order', () => {
    expect(parseNameAndIcon('BTC Price\nicon: glyph bitcoin #EA580C', 'show btc')).toEqual({
      title: 'BTC Price',
      icon: { kind: 'glyph', glyph: 'bitcoin', background: '#EA580C' }
    })
    expect(parseNameAndIcon('icon: glyph bitcoin #EA580C\nBTC Price', 'show btc').title).toBe('BTC Price')
  })

  it('keeps the title rules: a refusal is never a name, the prompt fills in', () => {
    const named = parseNameAndIcon("I can't build that\nicon: glyph zap #2563EB", 'a lightning tracker')
    expect(named.title).toBe('Lightning Tracker')
    expect(named.icon).toMatchObject({ glyph: 'zap' })
    expect(parseNameAndIconStrict("I can't build that").title).toBe('')
  })

  it('reads the route\'s JSON icon defensively', () => {
    expect(parseIconFromReply({ kind: 'glyph', glyph: 'zap', background: '#2563EB' })).toEqual({ kind: 'glyph', glyph: 'zap', background: '#2563EB' })
    expect(parseIconFromReply({ kind: 'image', url: 'javascript:alert(1)' })).toBeNull()
    expect(parseIconFromReply('zap')).toBeNull()
  })
})

describe('parseIconPending', () => {
  it('round-trips what the server parks, and drops a tampered one', () => {
    const pending = { kind: 'emoji', emoji: '🔥', background: '#DC2626', at: 5 }
    expect(parseIconPending(pending)).toEqual(pending)
    expect(parseIconPending({ ...pending, background: 'red' })).toBeNull()
    expect(iconChoiceOf(pending as never)).toEqual({ kind: 'emoji', emoji: '🔥', background: '#DC2626' })
  })
})

describe('version thumbnails', () => {
  it('lives in the author\'s folder, named by the commit', () => {
    const author = '1f0c3b1e-0000-4000-8000-000000000001'
    expect(versionThumbPath(author, 'abcdef0123456789-18f')).toBe(`${author}/widget-thumbs/abcdef0123456789-18f.jpg`)
    expect(versionThumbPath(author, '../x')).toBeNull()
    expect(versionThumbPath('../../etc', 'abcdef0123456789-18f')).toBeNull()
    expect(versionThumbPath(undefined, 'abcdef0123456789-18f')).toBeNull()
  })

  it('is uploaded only by its author, signed in, in cloud storage', () => {
    expect(shouldUploadVersionThumb({ cloud: true, me: 'a', author: 'a' })).toBe(true)
    expect(shouldUploadVersionThumb({ cloud: true, me: 'a', author: undefined })).toBe(true)
    expect(shouldUploadVersionThumb({ cloud: true, me: 'a', author: 'b' })).toBe(false)
    expect(shouldUploadVersionThumb({ cloud: false, me: 'a', author: 'a' })).toBe(false)
    expect(shouldUploadVersionThumb({ cloud: true, me: null, author: 'a' })).toBe(false)
  })
})
