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
  parsePosition,
  positionParam,
  queryValue,
  readDeepLink,
  resolveNamed,
  resolvePosition,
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
    const state = readDeepLink({ x: '1', y: '2', connectors: 'binance', notifications: '' })
    expect(state.screenIndex).toBe(1)
    expect(state.workspaceIndex).toBe(2)
    expect(state.surfaces.connectors).toBe('binance')
    expect(state.surfaces.notifications).toBe('')
  })

  it('reads the marketplace item key', () => {
    expect(readDeepLink({ market: 'abc-123' }).market).toBe('abc-123')
  })

  // A key present with no value is the whole point of the bare form, and is
  // different from a key that isn't there at all.
  it('distinguishes an absent key from an empty one', () => {
    expect(readDeepLink({ library: '' }).surfaces.library).toBe('')
    expect(readDeepLink({}).surfaces.library).toBeUndefined()
  })

  // Bots and Agents became widgets (a converted one keeps its id), so their old
  // keys are read as the places those things live now — and never written back.
  describe('the retired automation panels', () => {
    it('reads ?bots=<id> / ?agents=<id> as the widget intent', () => {
      expect(readDeepLink({ bots: 'bot-7' }).intents.widget).toBe('bot-7')
      expect(readDeepLink({ agents: 'agent-3' }).intents.widget).toBe('agent-3')
      expect(readDeepLink({ bots: 'bot-7' }).surfaces).toEqual({})
    })

    it('honours the legacy ?panel=bots&tab=<id> form the same way', () => {
      expect(readDeepLink({ panel: 'bots', tab: 'bot-7' }).intents.widget).toBe('bot-7')
      expect(readDeepLink({ panel: 'agents' }).surfaces.account).toBe('notices')
    })

    // Mission Control's fleet view lives on as Settings → Performance → Backends.
    it('reads ?bots=mission as Settings on the Performance Backends sub-tab', () => {
      expect(readDeepLink({ bots: 'mission' }).surfaces).toEqual({ settings: 'backends' })
    })

    it('lets an explicit ?settings (or old ?monitor) win over the ?bots=mission redirect', () => {
      expect(readDeepLink({ bots: 'mission', settings: 'general' }).surfaces.settings).toBe('general')
      expect(readDeepLink({ bots: 'mission', monitor: '' }).surfaces.settings).toBe('performance')
    })

    it('reads a bare ?bots / ?agents as Account → Notices', () => {
      expect(readDeepLink({ bots: '' }).surfaces.account).toBe('notices')
      expect(readDeepLink({ agents: '' }).surfaces.account).toBe('notices')
    })

    it('lets an explicit key win over the redirect', () => {
      expect(readDeepLink({ bots: 'bot-7', widget: 'Chart' }).intents.widget).toBe('Chart')
      expect(readDeepLink({ bots: '', account: 'plans' }).surfaces.account).toBe('plans')
    })

    it('drops the legacy keys on every write', () => {
      const next = writeDeepLink({ bots: 'mission', agents: 'a-1', utm_source: 'x' }, { surfaces: {} })
      expect(next).toEqual({ utm_source: 'x' })
    })
  })

  // Kwami, Reputation, Store and Themes folded into Copilot, Account, Marketplace
  // and Settings (2026-11-01), and Monitor into Settings → Performance (2026-11-02).
  // A link from before still lands on the same thing.
  describe('the panels that folded into another', () => {
    it('reads each old key as its host, on the tab that names it', () => {
      expect(readDeepLink({ kwami: '' }).surfaces).toEqual({ copilot: 'kwami' })
      expect(readDeepLink({ reputation: 'history' }).surfaces).toEqual({ account: 'reputation' })
      expect(readDeepLink({ store: '' }).surfaces).toEqual({ marketplace: 'store' })
      expect(readDeepLink({ themes: 'theme-abc' }).surfaces).toEqual({ settings: 'themes' })
      expect(readDeepLink({ monitor: '' }).surfaces).toEqual({ settings: 'performance' })
    })

    it('keeps the Performance Backends sub-tab, which names itself under Settings', () => {
      expect(readDeepLink({ monitor: 'backends' }).surfaces).toEqual({ settings: 'backends' })
      expect(readDeepLink({ monitor: 'overview' }).surfaces).toEqual({ settings: 'performance' })
      expect(readDeepLink({ monitor: 'nonsense' }).surfaces).toEqual({ settings: 'performance' })
    })

    it('keeps a Store shelf, which names itself under the Marketplace', () => {
      expect(readDeepLink({ store: 'purchases' }).surfaces).toEqual({ marketplace: 'purchases' })
      expect(readDeepLink({ store: 'nonsense' }).surfaces).toEqual({ marketplace: 'store' })
    })

    it('honours the legacy ?panel=<old id> form the same way', () => {
      expect(readDeepLink({ panel: 'kwami' }).surfaces).toEqual({ copilot: 'kwami' })
      expect(readDeepLink({ panel: 'store', tab: 'royalties' }).surfaces).toEqual({ marketplace: 'royalties' })
      expect(readDeepLink({ panel: 'monitor', tab: 'backends' }).surfaces).toEqual({ settings: 'backends' })
    })

    it('lets an explicit host key in the same link win', () => {
      expect(readDeepLink({ store: 'purchases', marketplace: 'theme' }).surfaces.marketplace).toBe('theme')
      expect(readDeepLink({ reputation: '', account: 'plans' }).surfaces.account).toBe('plans')
      expect(readDeepLink({ monitor: 'backends', settings: 'security' }).surfaces.settings).toBe('security')
    })

    it('drops the old keys on every write, and strips them with the rest', () => {
      const old = { kwami: '', reputation: 'history', store: 'purchases', themes: 'x', monitor: 'backends', utm_source: 'x' }
      expect(writeDeepLink(old, { surfaces: {} })).toEqual({ utm_source: 'x' })
      expect(stripDeepLink(old)).toEqual({ utm_source: 'x' })
    })

    it('no longer counts them as panel keys', () => {
      for (const key of ['kwami', 'reputation', 'store', 'themes', 'monitor']) expect(isPanelKey(key)).toBe(false)
    })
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
    expect(writeDeepLink({}, { surfaces: { library: '' } }).library).toBe('')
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
    const next = writeDeepLink({ settings: 'shortcuts' }, { surfaces: { marketplace: '' } })
    expect(next.settings).toBe('shortcuts')
  })

  it('rewrites the legacy pair into the bare key', () => {
    const next = writeDeepLink({ panel: 'community', tab: 'you' }, { surfaces: { community: 'you' } })
    expect(next.panel).toBeUndefined()
    expect(next.tab).toBeUndefined()
    expect(next.community).toBe('you')
  })

  it('drops an empty position or listing rather than writing blanks', () => {
    const next = writeDeepLink({ y: '2', market: 'abc' }, { surfaces: {}, workspaceIndex: null, market: null })
    expect(next.y).toBeUndefined()
    expect(next.market).toBeUndefined()
  })

  it('compares queries by content, not identity', () => {
    expect(sameQuery({ x: '1', y: '2' }, { y: '2', x: '1' })).toBe(true)
    expect(sameQuery({ y: '2' }, { x: '1', y: '2' })).toBe(false)
    expect(sameQuery({ y: '2' }, { y: '3' })).toBe(false)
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
      { widget: 'Chart', tag: 'defi', signup: '', signin: '', y: '2' },
      { surfaces: {} }
    )
    for (const key of INTENT_KEYS) expect(next[key]).toBeUndefined()
    // …without taking the state keys with it.
    expect(next.y).toBe('2')
  })

  it('separates intents from surfaces', () => {
    expect(isIntentKey('widget')).toBe(true)
    expect(isIntentKey('marketplace')).toBe(false)
  })
})

// A maximized panel is a place: it has an address, so it survives a reload and can
// be sent to someone.
describe('the maximized panel', () => {
  it('reads the panel a link names', () => {
    expect(readDeepLink({ community: 'chat', full: 'community' }).full).toBe('community')
  })

  it('reads a bare ?full as the panel the same link opens', () => {
    expect(readDeepLink({ community: 'chat', full: null }).full).toBe('community')
    // Strip order decides between two.
    expect(readDeepLink({ settings: 'themes', copilot: 'chat', full: null }).full).toBe('copilot')
    // The widgets panel on its Marketplace tab is addressed by ?marketplace.
    expect(readDeepLink({ marketplace: 'theme', full: null }).full).toBe('library')
  })

  it('treats a value that is no panel like a bare key', () => {
    expect(readDeepLink({ settings: 'themes', full: '1' }).full).toBe('settings')
  })

  it('says nothing when no panel can be meant', () => {
    expect(readDeepLink({ full: null }).full).toBeUndefined()
    expect(readDeepLink({ community: 'chat' }).full).toBeUndefined()
  })

  it('writes the panel id, and drops the key when nothing is maximized', () => {
    expect(writeDeepLink({}, { surfaces: { community: 'chat' }, full: 'community' }))
      .toEqual({ community: 'chat', full: 'community' })
    expect(writeDeepLink({ community: 'chat', full: 'community' }, { surfaces: {}, full: null }))
      .toEqual({ community: 'chat' })
  })

  it('leaves the key alone when the caller says nothing about it', () => {
    expect(writeDeepLink({ full: 'settings' }, { surfaces: {} })).toEqual({ full: 'settings' })
  })

  it('is one of the keys a scrubbed address bar loses', () => {
    expect(stripDeepLink({ community: 'chat', full: 'community', utm: 'x' })).toEqual({ utm: 'x' })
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

// The canvas as a coordinate: `/?x=1&y=2` is the first screen of the second
// workspace. Two digits instead of two names that have to be spelled, cased and
// percent-encoded correctly — and nothing in the address bar saying what someone
// called their workspaces. The name form it replaced still has to READ, though:
// links live in year-old chat threads.
describe('the canvas coordinate', () => {
  it('reads x as the screen and y as the workspace, both 1-based', () => {
    const state = readDeepLink({ x: '1', y: '2' })
    expect(state.screenIndex).toBe(1)
    expect(state.workspaceIndex).toBe(2)
  })

  it('reports an absent coordinate as absent', () => {
    const state = readDeepLink({})
    expect(state.screenIndex).toBeUndefined()
    expect(state.workspaceIndex).toBeUndefined()
  })

  // A coordinate that is not a position is not a position: better to ignore the key
  // and show what is already there than to guess at "?y=first" or "?y=-1".
  it('ignores a value that is not a position', () => {
    for (const value of ['0', '-1', '1.5', 'Forex', '', '1000', '01e2']) {
      expect(parsePosition(value)).toBeUndefined()
    }
    expect(parsePosition('1')).toBe(1)
    expect(parsePosition('999')).toBe(999)
    expect(parsePosition(['2', '3'])).toBe(2)
  })

  it('writes a position and drops one there is nothing to point at', () => {
    expect(positionParam(3)).toBe('3')
    expect(positionParam(0)).toBeNull()
    expect(positionParam(2.5)).toBeNull()
    expect(positionParam(null)).toBeNull()
    expect(positionParam(undefined)).toBeNull()
  })

  it('resolves a position against a list, and answers null past its end', () => {
    const list = ['first', 'second']
    expect(resolvePosition(list, 1)).toBe('first')
    expect(resolvePosition(list, 2)).toBe('second')
    // Not "the last one": a list that has not hydrated this far yet is a link still
    // waiting, and the engine retries it.
    expect(resolvePosition(list, 3)).toBeNull()
    expect(resolvePosition(list, 0)).toBeNull()
    expect(resolvePosition([], 1)).toBeNull()
  })

  it('round-trips through the writer, x before y', () => {
    const next = writeDeepLink({}, { surfaces: {}, screenIndex: 1, workspaceIndex: 2 })
    expect(next.x).toBe('1')
    expect(next.y).toBe('2')
    expect(Object.keys(next)).toEqual(['x', 'y'])
  })

  it('leaves a coordinate alone when the caller says nothing about it', () => {
    const next = writeDeepLink({ x: '1', y: '2' }, { surfaces: { marketplace: '' } })
    expect(next.x).toBe('1')
    expect(next.y).toBe('2')
  })

  describe('the name form it replaced', () => {
    it('still reads ?w= and ?screen=', () => {
      const state = readDeepLink({ w: 'Forex', screen: 'Oanda' })
      expect(state.workspace).toBe('Forex')
      expect(state.screen).toBe('Oanda')
    })

    it('loses to the coordinate when a link somehow carries both', () => {
      const state = readDeepLink({ w: 'Forex', screen: 'Oanda', x: '3', y: '4' })
      expect(state.screenIndex).toBe(3)
      expect(state.workspaceIndex).toBe(4)
      // Both are still reported; applyLayout is the one place that picks.
      expect(state.workspace).toBe('Forex')
    })

    // Same rule as the legacy `?panel=` pair: once anything is written, the names
    // would be a second, drifting copy of the same place.
    it('is rewritten away by the writer', () => {
      const next = writeDeepLink({ w: 'Forex', screen: 'Oanda' }, { surfaces: {}, screenIndex: 1, workspaceIndex: 2 })
      expect(next.w).toBeUndefined()
      expect(next.screen).toBeUndefined()
      expect(next.x).toBe('1')
      expect(next.y).toBe('2')
    })
  })
})

// A live session is a PLACE, so `?collab=` behaves like `?x=` and not like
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
    expect(stripDeepLink({ collab: 'sess-1', y: '2', utm_source: 'nl' }))
      .toEqual({ collab: 'sess-1', utm_source: 'nl' })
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

  it('builds a workspace + screen link as a coordinate', () => {
    expect(screenLink(2, 1)).toBe('/?x=1&y=2')
    // A workspace on its own — "that square, wherever I left it".
    expect(screenLink(2)).toBe('/?y=2')
    // …and a screen on its own, which is what a link between screens of the
    // workspace you are already in should say.
    expect(screenLink(null, 3)).toBe('/?x=3')
  })

  it('builds a link down to one widget', () => {
    expect(screenLink(2, 1, 'BTC Chart')).toBe('/?x=1&y=2&widget=BTC+Chart')
  })

  it('points at the dashboard rather than at nothing when it has no position', () => {
    expect(screenLink(0)).toBe('/')
    expect(screenLink(null, null)).toBe('/')
  })

  it('builds a surface link, focused or bare', () => {
    expect(surfaceLink('connectors', 'binance')).toBe('/?connectors=binance')
    expect(surfaceLink('marketplace')).toBe('/?marketplace')
  })

  // Round trip: what the builders emit is what the reader understands.
  it('round-trips through the reader', () => {
    const link = new URL(screenLink(2, 1), 'https://x.nexow.ai')
    const query = Object.fromEntries(link.searchParams.entries())
    const state = readDeepLink(query)
    expect(state.workspaceIndex).toBe(2)
    expect(state.screenIndex).toBe(1)
  })
})

// What the writer pushes when URL sync is turned off in Settings: every owned key
// gone, everything foreign untouched.
describe('stripping a link', () => {
  it('removes every key the module owns, including the legacy pairs and intents', () => {
    const next = stripDeepLink({
      x: '1',
      y: '2',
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
    const next = stripDeepLink({ y: '2', code: 'oauth-abc', utm_source: 'newsletter' })
    expect(next.code).toBe('oauth-abc')
    expect(next.utm_source).toBe('newsletter')
    expect('y' in next).toBe(false)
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
