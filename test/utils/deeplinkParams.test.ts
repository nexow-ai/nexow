// The URL contract, tested where it is pure.
//
// These links are the app's public surface: people paste them into chats, put them
// in docs, and follow them a year later. So the properties worth pinning are the
// ones that make a link keep working — old forms still parse, unknown keys survive
// a rewrite, and a name that has been recapitalised still resolves.

import { describe, it, expect } from 'vitest'
import {
  DEEP_LINK_KEYS,
  PANEL_KEYS,
  POPUP_KEYS,
  absoluteMarketLink,
  hasKey,
  isPanelKey,
  isPopupKey,
  marketLink,
  nameParam,
  queryValue,
  readDeepLink,
  resolveNamed,
  sameQuery,
  screenLink,
  slugify,
  surfaceLink,
  writeDeepLink
} from '~/deeplink/params'

describe('reading a link', () => {
  it('opens a panel from its bare key', () => {
    expect(readDeepLink({ marketplace: '' }).surfaces.marketplace).toBe('')
  })

  it('carries sub-state as the key value — the ?connectors=binance shape', () => {
    expect(readDeepLink({ connectors: 'binance' }).surfaces.connectors).toBe('binance')
    expect(readDeepLink({ account: 'plans' }).surfaces.account).toBe('plans')
  })

  it('composes several surfaces in one link', () => {
    const state = readDeepLink({ w: 'Forex', screen: 'Oanda', connectors: 'binance', notifications: '' })
    expect(state.workspace).toBe('Forex')
    expect(state.screen).toBe('Oanda')
    expect(state.surfaces.connectors).toBe('binance')
    expect(state.surfaces.notifications).toBe('')
  })

  it('reads the marketplace item key', () => {
    expect(readDeepLink({ market: 'abc-123' }).market).toBe('abc-123')
  })

  // A key present with no value is the whole point of the bare form, and is
  // different from a key that isn't there at all.
  it('distinguishes an absent key from an empty one', () => {
    expect(readDeepLink({ bots: '' }).surfaces.bots).toBe('')
    expect(readDeepLink({}).surfaces.bots).toBeUndefined()
  })

  it('ignores keys this build does not know', () => {
    const state = readDeepLink({ teleporter: 'on', utm_source: 'x' })
    expect(Object.keys(state.surfaces)).toHaveLength(0)
  })

  describe('the pre-bare-key form', () => {
    it('still opens the panel it named', () => {
      expect(readDeepLink({ panel: 'marketplace' }).surfaces.marketplace).toBe('')
    })

    it('still carries its tab', () => {
      expect(readDeepLink({ panel: 'community', tab: 'you' }).surfaces.community).toBe('you')
    })

    it('loses to the bare key when a link somehow carries both', () => {
      const state = readDeepLink({ panel: 'settings', tab: 'general', settings: 'devices' })
      expect(state.surfaces.settings).toBe('devices')
    })
  })

  it('takes the first value of a repeated key', () => {
    expect(queryValue(['binance', 'kraken'])).toBe('binance')
    expect(queryValue(null)).toBe('')
  })

  it('sees a key whose value is empty', () => {
    expect(hasKey({ marketplace: '' }, 'marketplace')).toBe(true)
    expect(hasKey({ marketplace: undefined }, 'marketplace')).toBe(false)
    expect(hasKey({}, 'marketplace')).toBe(false)
  })
})

describe('writing a link', () => {
  it('writes an open surface and drops a closed one', () => {
    const next = writeDeepLink({ settings: 'general' }, { surfaces: { settings: null, marketplace: 'theme' } })
    expect(next.settings).toBeUndefined()
    expect(next.marketplace).toBe('theme')
  })

  it('writes a bare key for a surface with no sub-state', () => {
    expect(writeDeepLink({}, { surfaces: { bots: '' } }).bots).toBe('')
  })

  // The single most important property: the writer runs on every state change, and
  // eating somebody else's parameter would break signup links, OAuth returns and
  // every campaign URL.
  it('leaves parameters it does not own alone', () => {
    const next = writeDeepLink(
      { utm_source: 'newsletter', code: 'oauth-abc', signup: '' },
      { surfaces: { marketplace: '' } }
    )
    expect(next.utm_source).toBe('newsletter')
    expect(next.code).toBe('oauth-abc')
    expect(next.signup).toBe('')
  })

  it('says nothing about surfaces the caller did not mention', () => {
    const next = writeDeepLink({ agents: '' }, { surfaces: { marketplace: '' } })
    expect(next.agents).toBe('')
  })

  it('rewrites the legacy pair into the bare key', () => {
    const next = writeDeepLink({ panel: 'community', tab: 'you' }, { surfaces: { community: 'you' } })
    expect(next.panel).toBeUndefined()
    expect(next.tab).toBeUndefined()
    expect(next.community).toBe('you')
  })

  it('drops empty workspace/screen/market rather than writing blanks', () => {
    const next = writeDeepLink({ w: 'Forex', market: 'x' }, { surfaces: {}, workspace: '', market: null })
    expect(next.w).toBeUndefined()
    expect(next.market).toBeUndefined()
  })

  it('compares queries by content, not identity', () => {
    expect(sameQuery({ w: 'Forex', screen: 'Oanda' }, { screen: 'Oanda', w: 'Forex' })).toBe(true)
    expect(sameQuery({ w: 'Forex' }, { w: 'Forex', screen: 'Oanda' })).toBe(false)
    expect(sameQuery({ w: 'Forex' }, { w: 'Crypto' })).toBe(false)
  })
})

describe('names in links', () => {
  it('folds case, spacing and punctuation into one comparable slug', () => {
    expect(slugify('Forex Screen')).toBe('forex-screen')
    expect(slugify('  FOREX   screen  ')).toBe('forex-screen')
    expect(slugify('Forex — Screen!')).toBe('forex-screen')
  })

  it('strips accents so a renamed workspace still resolves', () => {
    expect(slugify('Análisis')).toBe('analisis')
  })

  it('keeps the readable form in the URL', () => {
    expect(nameParam('  Forex  ')).toBe('Forex')
  })

  describe('resolving one', () => {
    const list = [
      { id: 'w1', name: 'Forex' },
      { id: 'w2', name: 'Crypto Desk' },
      { id: 'w3', name: '2' }
    ]

    it('matches an exact id — what a copied link carries', () => {
      expect(resolveNamed(list, 'w2')?.name).toBe('Crypto Desk')
    })

    it('matches a name however it was capitalised', () => {
      expect(resolveNamed(list, 'forex')?.id).toBe('w1')
      expect(resolveNamed(list, 'Crypto Desk')?.id).toBe('w2')
      expect(resolveNamed(list, 'crypto-desk')?.id).toBe('w2')
    })

    // A name that looks like a number must still win, or a workspace called "2"
    // becomes unreachable by its own name.
    it('prefers a name over a position', () => {
      expect(resolveNamed(list, '2')?.id).toBe('w3')
    })

    it('falls back to a 1-based position', () => {
      expect(resolveNamed(list, '1')?.id).toBe('w1')
      expect(resolveNamed(list, '3')?.id).toBe('w3')
    })

    it('answers null rather than guessing', () => {
      expect(resolveNamed(list, 'Nope')).toBeNull()
      expect(resolveNamed(list, '9')).toBeNull()
      expect(resolveNamed([], 'Forex')).toBeNull()
    })
  })
})

describe('building links to share', () => {
  it('builds a listing link', () => {
    expect(marketLink('abc-123')).toBe('/?market=abc-123')
    expect(absoluteMarketLink('abc-123', 'https://x.nexow.ai/')).toBe('https://x.nexow.ai/?market=abc-123')
  })

  it('builds a workspace + screen link', () => {
    expect(screenLink('Forex', 'Oanda')).toBe('/?w=Forex&screen=Oanda')
    expect(screenLink('Forex')).toBe('/?w=Forex')
  })

  it('builds a surface link, focused or bare', () => {
    expect(surfaceLink('connectors', 'binance')).toBe('/?connectors=binance')
    expect(surfaceLink('marketplace')).toBe('/?marketplace')
  })

  // Round trip: what the builders emit is what the reader understands.
  it('round-trips through the reader', () => {
    const link = new URL(screenLink('Crypto Desk', 'Oanda'), 'https://x.nexow.ai')
    const query = Object.fromEntries(link.searchParams.entries())
    const state = readDeepLink(query)
    expect(state.workspace).toBe('Crypto Desk')
    expect(state.screen).toBe('Oanda')
  })
})

describe('the key catalogue', () => {
  it('claims every panel and popup key', () => {
    for (const key of [...PANEL_KEYS, ...POPUP_KEYS]) expect(DEEP_LINK_KEYS).toContain(key)
  })

  it('keeps the connectors id the rename deliberately preserved', () => {
    expect(isPanelKey('connectors')).toBe(true)
    expect(isPanelKey('connections')).toBe(false)
  })

  it('separates panels from dock popups', () => {
    expect(isPopupKey('notifications')).toBe(true)
    expect(isPopupKey('marketplace')).toBe(false)
  })
})
