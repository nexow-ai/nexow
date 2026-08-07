// The URL contract, tested where it is pure.
//
// These links are the app's public surface: people paste them into chats, put them
// in docs, and follow them a year later. So the properties worth pinning are the
// ones that make a link keep working — old forms still parse, unknown keys survive
// a rewrite, and a name that has been recapitalised still resolves.

import { describe, it, expect } from 'vitest'
import {
  COLLAB_KEY,
  DEEP_LINK_KEYS,
  INTENT_KEYS,
  PANEL_KEYS,
  POPUP_KEYS,
  absoluteCollabLink,
  absoluteMarketLink,
  collabLink,
  hasKey,
  isIntentKey,
  isPanelKey,
  isPopupKey,
  marketLink,
  marketSearchLink,
  nameParam,
  queryValue,
  readDeepLink,
  resolveNamed,
  sameQuery,
  screenLink,
  slugify,
  stripDeepLink,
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
  // eating somebody else's parameter would break OAuth returns, billing returns and
  // every campaign URL.
  it('leaves parameters it does not own alone', () => {
    const next = writeDeepLink(
      { utm_source: 'newsletter', code: 'oauth-abc', billing: 'success', session_id: 'cs_123' },
      { surfaces: { marketplace: '' } }
    )
    expect(next.utm_source).toBe('newsletter')
    expect(next.code).toBe('oauth-abc')
    expect(next.billing).toBe('success')
    expect(next.session_id).toBe('cs_123')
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

// Intents name something to DO, not somewhere to be. They fire once and leave, so
// a reload doesn't re-trigger them and a copied URL carries a place rather than an
// instruction.
describe('intents', () => {
  it('reads the one-shot keys', () => {
    const state = readDeepLink({ widget: 'Chart', tag: 'defi', signup: '' })
    expect(state.intents.widget).toBe('Chart')
    expect(state.intents.tag).toBe('defi')
    expect(state.intents.signup).toBe('')
  })

  it('reports an absent intent as absent, not empty', () => {
    expect(readDeepLink({}).intents.widget).toBeUndefined()
  })

  it('is always stripped by the writer', () => {
    const next = writeDeepLink(
      { widget: 'Chart', tag: 'defi', signup: '', signin: '', w: 'Forex' },
      { surfaces: {} }
    )
    for (const key of INTENT_KEYS) expect(next[key]).toBeUndefined()
    // …without taking the state keys with it.
    expect(next.w).toBe('Forex')
  })

  it('separates intents from surfaces', () => {
    expect(isIntentKey('widget')).toBe(true)
    expect(isIntentKey('marketplace')).toBe(false)
  })
})

describe('the catalogue search', () => {
  it('reads ?q=', () => {
    expect(readDeepLink({ marketplace: 'widget', q: 'binance' }).search).toBe('binance')
  })

  it('round-trips through the writer', () => {
    expect(writeDeepLink({}, { surfaces: { marketplace: 'widget' }, search: 'binance' }).q).toBe('binance')
  })

  it('drops an empty search rather than writing ?q=', () => {
    expect(writeDeepLink({ q: 'old' }, { surfaces: {}, search: '' }).q).toBeUndefined()
  })

  it('builds a shareable search link', () => {
    expect(marketSearchLink('widget', 'binance')).toBe('/?marketplace=widget&q=binance')
    expect(marketSearchLink('theme')).toBe('/?marketplace=theme')
  })
})

// A live session is a PLACE, so `?collab=` behaves like `?w=` and not like
// `?widget=`: it round-trips, it survives a rewrite, and it is never fired-and-
// forgotten. Getting that classification wrong would strip the key on the first
// state change and drop the guest back onto their own workspace mid-session.
describe('live collaboration links', () => {
  it('reads the session id', () => {
    expect(readDeepLink({ collab: 'sess-1' }).collab).toBe('sess-1')
    expect(readDeepLink({}).collab).toBeUndefined()
  })

  it('round-trips through the writer', () => {
    expect(writeDeepLink({}, { surfaces: {}, collab: 'sess-1' })[COLLAB_KEY]).toBe('sess-1')
  })

  it('drops the key when the guest leaves, rather than writing a blank', () => {
    const next = writeDeepLink({ collab: 'sess-1' }, { surfaces: {}, collab: null })
    expect(next.collab).toBeUndefined()
  })

  it('leaves the key alone when the caller says nothing about it', () => {
    // The sync engine only hands over surfaces it owns; a context where the collab
    // store isn't mounted must not silently delete an active session's key.
    expect(writeDeepLink({ collab: 'sess-1' }, { surfaces: {} }).collab).toBe('sess-1')
  })

  it('is a place, not an intent — the writer never strips it on its own', () => {
    const next = writeDeepLink({ collab: 'sess-1', widget: 'Chart' }, { surfaces: {} })
    expect(next.widget).toBeUndefined()
    expect(next.collab).toBe('sess-1')
    expect(INTENT_KEYS as readonly string[]).not.toContain(COLLAB_KEY)
  })

  it('survives "hide my location" — the session id is the guest\'s only way back in', () => {
    // Owned by this module (so the writer manages it), yet exempt from the scrub:
    // every other key names state the app can re-derive, but a scrubbed session id
    // is unrecoverable — a refresh would drop the guest out of the live session.
    expect(DEEP_LINK_KEYS).toContain(COLLAB_KEY)
    expect(stripDeepLink({ collab: 'sess-1', w: 'Forex', utm_source: 'x' }))
      .toEqual({ collab: 'sess-1', utm_source: 'x' })
  })

  it('builds a link an owner can paste', () => {
    expect(collabLink('sess-1')).toBe('/?collab=sess-1')
    expect(collabLink('a/b?c')).toBe('/?collab=a%2Fb%3Fc')
    expect(absoluteCollabLink('sess-1', 'https://nexow.ai/')).toBe('https://nexow.ai/?collab=sess-1')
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

  it('builds a link down to one widget', () => {
    expect(screenLink('Forex', 'Oanda', 'BTC Chart')).toBe('/?w=Forex&screen=Oanda&widget=BTC+Chart')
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

// What the writer pushes when URL sync is turned off in Settings: every owned key
// gone, everything foreign untouched.
describe('stripping a link', () => {
  it('removes every key the module owns, including the legacy pair and intents', () => {
    const next = stripDeepLink({
      w: 'Forex',
      screen: 'Oanda',
      marketplace: 'widget',
      q: 'binance',
      market: 'abc-123',
      widget: 'Chart',
      panel: 'settings',
      tab: 'general'
    })
    expect(Object.keys(next)).toHaveLength(0)
  })

  it('leaves parameters it does not own strictly alone', () => {
    const next = stripDeepLink({ w: 'Forex', code: 'oauth-abc', utm_source: 'newsletter' })
    expect(next.code).toBe('oauth-abc')
    expect(next.utm_source).toBe('newsletter')
    expect('w' in next).toBe(false)
  })

  it('does nothing to a query that is already clean', () => {
    expect(sameQuery(stripDeepLink({ code: 'x' }), { code: 'x' })).toBe(true)
    expect(sameQuery(stripDeepLink({}), {})).toBe(true)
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
