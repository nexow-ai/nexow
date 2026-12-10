import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AI_VENUE_TYPES,
  CAPABILITIES,
  FINANCE_CAPABILITIES,
  FINANCE_VENUE_TYPES,
  SERVICE_VENUE_TYPES,
  SOCIAL_VENUE_TYPES,
  VENUE_TYPES,
  VENUE_TYPE_ICONS,
  filterCatalog,
  getCatalog,
  getVenue,
  searchOtherTabs,
  tabForVenue,
  validCapabilitiesFor,
  validVenueTypesFor,
  venueMatchesQuery,
  type ConnectionsTab
} from '~/connections/connectionCatalog'

describe('connectionCatalog', () => {
  it('exposes the capability facet options', () => {
    expect(CAPABILITIES).toEqual([
      'trading',
      'market_data',
      'economic_data',
      'news',
      'payments',
      'db_sql',
      'db_nosql',
      'db_vector',
      'db_sheet',
      'social_feed',
      'social_search',
      'web_browser',
      'web_scraping',
      'web_search',
      'open_data',
      'observability',
      // The API connectors' business tools (CRM, accounting, projects…): their own facet.
      'work_apps',
      'wallet_tracking',
      'ai_text',
      'ai_image',
      'ai_video'
    ])
  })

  it('derives capabilities from trading boolean', () => {
    expect(getVenue('oanda')?.capabilities).toEqual(['trading', 'market_data'])
    expect(getVenue('massive')?.capabilities).toEqual(['market_data', 'economic_data', 'news'])
    expect(getVenue('postgres')?.capabilities).toEqual(['db_sql'])
    // A spreadsheet is tabular but has no query language, so it gets its own
    // facet rather than promising the SQL one.
    const sheets = getVenue('google_sheets')
    expect(sheets?.capabilities).toEqual(['db_sheet'])
    // Connectable: declared available AND a registry adapter exists (the catalog
    // derives one from the other, so this also guards the registry wiring).
    expect(sheets?.available).toBe(true)
    expect(sheets?.logoUrl).toBeTruthy()
    // Discoverable from a prompt that never names the venue.
    expect(venueMatchesQuery('google_sheets', 'chart my spreadsheet')).toBe(true)
  })

  it('marks Alpaca available with market data and trading', () => {
    const alpaca = getVenue('alpaca')
    expect(alpaca?.available).toBe(true)
    expect(alpaca?.capabilities).toContain('trading')
    expect(alpaca?.capabilities).toContain('market_data')
    expect(alpaca?.logoUrl).toBeTruthy()
    expect(alpaca?.bannerLogoUrl).toBeTruthy()
  })

  it('the Trading filter shows tradeable venues only', () => {
    const trading = filterCatalog({ capabilities: ['trading'] })
    expect(trading.some((v) => v.id === 'oanda')).toBe(true)
    expect(trading.some((v) => v.id === 'massive')).toBe(false)
  })

  it('the Market data filter includes all data providers and trading venues', () => {
    const md = filterCatalog({ capabilities: ['market_data'] })
    expect(md.some((v) => v.id === 'massive')).toBe(true)
    expect(md.some((v) => v.id === 'oanda')).toBe(true)
    expect(md.some((v) => v.id === 'postgres')).toBe(false)
  })

  it('the Economic data filter shows data-only feeds', () => {
    const data = filterCatalog({ capabilities: ['economic_data'] })
    expect(data.some((v) => v.id === 'massive')).toBe(true)
    expect(data.some((v) => v.id === 'oanda')).toBe(false)
  })

  it('the News filter shows venues with news feeds', () => {
    const news = filterCatalog({ capabilities: ['news'], tab: 'finance' })
    expect(news.some((v) => v.id === 'alpha_vantage')).toBe(true)
    expect(news.some((v) => v.id === 'massive')).toBe(true)
    expect(news.some((v) => v.id === 'finnhub')).toBe(true)
    expect(news.some((v) => v.id === 'eodhd')).toBe(true)
    expect(news.some((v) => v.id === 'oanda')).toBe(false)
    expect(news.some((v) => v.id === 'postgres')).toBe(false)
  })

  it('orders the catalog alphabetically by name', () => {
    const names = getCatalog().map((v) => v.name)
    const sorted = [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    expect(names).toEqual(sorted)
  })

  it('validCapabilitiesFor disables db when market facets are selected', () => {
    const fx = validCapabilitiesFor(['fx'], [])
    expect(fx.has('db_sql')).toBe(false)
    expect(fx.has('trading')).toBe(true)

    const all = validCapabilitiesFor([], [])
    expect(all.has('db_sql')).toBe(true)
  })

  describe('venueMatchesQuery (codegen brief relevance)', () => {
    it('matches by venue id or name', () => {
      expect(venueMatchesQuery('oanda', 'build an OANDA fx panel')).toBe(true)
    })

    // The open-data venues match by TOPIC, not by name — nobody types "open_meteo"
    // when they want a weather widget. These keywords are what routes each domain's
    // reference doc into the builder's context, so losing one silently reverts that
    // domain to guessed endpoints.
    it('routes topic wordings to the open-data venue that serves them', () => {
      expect(venueMatchesQuery('open_meteo', 'weather in Madrid this week')).toBe(true)
      expect(venueMatchesQuery('open_meteo', 'show the air quality near Tokyo')).toBe(true)
      expect(venueMatchesQuery('frankfurter', 'convert usd to gbp at the latest exchange rate')).toBe(true)
      expect(venueMatchesQuery('world_bank', 'gdp per capita by country')).toBe(true)
      expect(venueMatchesQuery('usgs_earthquake', 'recent earthquakes on a map')).toBe(true)
      expect(venueMatchesQuery('wikipedia', 'a wikipedia summary card')).toBe(true)
      expect(venueMatchesQuery('nager_date', 'public holidays in Spain next year')).toBe(true)
      expect(venueMatchesQuery('nominatim', 'geocode this address and pin it')).toBe(true)
      expect(venueMatchesQuery('opensky', 'live flights over London')).toBe(true)
    })

    it('does not drag an open-data brief into an unrelated market request', () => {
      expect(venueMatchesQuery('open_meteo', 'BTC candlestick chart with volume')).toBe(false)
      expect(venueMatchesQuery('nager_date', 'BTC candlestick chart with volume')).toBe(false)
      expect(venueMatchesQuery('opensky', 'BTC candlestick chart with volume')).toBe(false)
    })
  })

  describe('connections panel tabs', () => {
    it('the Finance tab includes market venues only', () => {
      const finance = filterCatalog({ tab: 'finance' })
      expect(finance.some((v) => v.id === 'oanda')).toBe(true)
      expect(finance.some((v) => v.id === 'postgres')).toBe(false)
      expect(finance.every((v) => v.kind === 'market')).toBe(true)
    })

    it('the Data tab includes database venues only', () => {
      const data = filterCatalog({ tab: 'data' })
      expect(data.some((v) => v.id === 'postgres')).toBe(true)
      expect(data.some((v) => v.id === 'oanda')).toBe(false)
      expect(data.every((v) => v.kind === 'db')).toBe(true)
    })

    it('the Socials tab includes social venues only', () => {
      const socials = filterCatalog({ tab: 'socials' })
      for (const id of [
        'telegram',
        'twitter',
        'youtube',
        'discord',
        'spotify',
        'strava',
        'reddit',
        'hackernews',
        'bluesky',
        'mastodon',
        'lemmy',
        'devto'
      ]) {
        expect(socials.some((v) => v.id === id), id).toBe(true)
      }
      expect(socials.some((v) => v.id === 'oanda')).toBe(false)
      expect(socials.every((v) => v.kind === 'social')).toBe(true)
    })

    it('the Wallets tab includes wallet venues only', () => {
      const wallets = filterCatalog({ tab: 'wallets' })
      for (const id of ['metamask', 'phantom', 'ledger', 'trust_wallet', 'coinbase_wallet']) {
        expect(wallets.some((v) => v.id === id), id).toBe(true)
      }
      expect(wallets.some((v) => v.id === 'oanda')).toBe(false)
      expect(wallets.every((v) => v.kind === 'wallet')).toBe(true)
      expect(getVenue('metamask')?.capabilities).toEqual(['wallet_tracking'])
    })

    it('marks the wired wallet venues available', () => {
      expect(getVenue('metamask')?.available).toBe(true)
      expect(getVenue('phantom')?.available).toBe(true)
      expect(getVenue('coinbase_wallet')?.available).toBe(true)
      expect(getVenue('trust_wallet')?.available).toBe(true)
      expect(getVenue('ledger')?.available).toBe(true)
    })

    it('the Services tab includes service venues only', () => {
      const services = filterCatalog({ tab: 'services' })
      expect(services.some((v) => v.id === 'browserbase')).toBe(true)
      expect(services.some((v) => v.id === 'oanda')).toBe(false)
      expect(services.every((v) => v.kind === 'service')).toBe(true)
      expect(getVenue('browserbase')?.capabilities).toEqual(['web_browser'])
    })

    it('lists the browser, scraping, and search services available with logos and banners', () => {
      const expected: Array<{ id: string; capability: string }> = [
        { id: 'browser_use', capability: 'web_browser' },
        { id: 'steel', capability: 'web_browser' },
        { id: 'browserless', capability: 'web_browser' },
        { id: 'anchor_browser', capability: 'web_browser' },
        { id: 'firecrawl', capability: 'web_scraping' },
        { id: 'apify', capability: 'web_scraping' },
        { id: 'bright_data', capability: 'web_scraping' },
        { id: 'tavily', capability: 'web_search' }
      ]
      const services = filterCatalog({ tab: 'services' })
      for (const { id, capability } of expected) {
        const v = getVenue(id)
        expect(v, id).toBeTruthy()
        expect(v?.status, id).toBe('available')
        expect(v?.available, id).toBe(true)
        expect(v?.capabilities, id).toEqual([capability])
        expect(v?.logoUrl, id).toBeTruthy()
        expect(v?.bannerLogoUrl, id).toBeTruthy()
        expect(services.some((s) => s.id === id), id).toBe(true)
      }
      expect(getVenue('browserbase')?.bannerLogoUrl).toBeTruthy()
    })

    it('lists open/public data services with logos, banners, and availability', () => {
      const keylessAvailable = [
        'open_meteo',
        'frankfurter',
        'world_bank',
        'usgs_earthquake',
        'wikipedia',
        'nager_date'
      ]
      const keyedAvailable = ['fred', 'nasa', 'openaq', 'guardian', 'data_gov']
      const services = filterCatalog({ tab: 'services' })

      for (const id of [...keylessAvailable, ...keyedAvailable, 'nominatim', 'opensky']) {
        const v = getVenue(id)
        expect(v, id).toBeTruthy()
        expect(v?.kind, id).toBe('service')
        expect(v?.status, id).toBe('available')
        expect(v?.available, id).toBe(true)
        expect(v?.logoUrl, id).toBeTruthy()
        expect(v?.bannerLogoUrl, id).toBeTruthy()
        expect(services.some((s) => s.id === id), id).toBe(true)
      }

      expect(getVenue('open_meteo')?.capabilities).toEqual(['open_data'])
      expect(getVenue('frankfurter')?.capabilities).toEqual(['open_data'])
      expect(getVenue('wikipedia')?.capabilities).toEqual(['open_data'])
      expect(getVenue('guardian')?.capabilities).toEqual(['news'])
      expect(getVenue('openaq')?.capabilities).toEqual(['open_data'])
      expect(getVenue('nominatim')?.capabilities).toEqual(['open_data'])
      expect(filterCatalog({ capabilities: ['open_data'], tab: 'services' }).length).toBeGreaterThan(0)
      expect(filterCatalog({ capabilities: ['news'], tab: 'services' }).some((v) => v.id === 'guardian')).toBe(
        true
      )
    })

    it('derives social capabilities: feed always, search only when flagged', () => {
      expect(getVenue('telegram')?.capabilities).toEqual(['social_feed'])
      expect(getVenue('twitter')?.capabilities).toEqual(['social_feed', 'social_search'])
      expect(getVenue('youtube')?.capabilities).toEqual(['social_feed', 'social_search'])
      expect(getVenue('discord')?.capabilities).toEqual(['social_feed'])
      expect(getVenue('spotify')?.capabilities).toEqual(['social_feed', 'social_search'])
      expect(getVenue('reddit')?.capabilities).toEqual(['social_feed', 'social_search'])
      expect(getVenue('hackernews')?.capabilities).toEqual(['social_feed', 'social_search'])
      // Bluesky's public AppView serves searchPosts to authenticated clients only,
      // so it advertises the feed facet alone.
      expect(getVenue('bluesky')?.capabilities).toEqual(['social_feed'])
      expect(getVenue('mastodon')?.capabilities).toEqual(['social_feed', 'social_search'])
      expect(getVenue('lemmy')?.capabilities).toEqual(['social_feed', 'social_search'])
      expect(getVenue('devto')?.capabilities).toEqual(['social_feed', 'social_search'])
      expect(getVenue('strava')?.capabilities).toEqual(['social_feed'])
    })

    it('marks the social venues available with a resolved logo and banner', () => {
      for (const id of ['telegram', 'twitter', 'youtube', 'discord', 'spotify', 'strava']) {
        const v = getVenue(id)
        expect(v?.available, id).toBe(true)
        expect(v?.logoUrl, id).toBeTruthy()
        expect(v?.bannerLogoUrl, id).toBeTruthy()
      }
      // The keyless social venues ship an icon; the banner is optional by design.
      for (const id of ['reddit', 'hackernews', 'bluesky', 'mastodon', 'lemmy', 'devto']) {
        const v = getVenue(id)
        expect(v?.available, id).toBe(true)
        expect(v?.logoUrl, id).toBeTruthy()
      }
    })

    it('resolves banner logos for wallet venues', () => {
      for (const id of ['metamask', 'phantom', 'ledger', 'trust_wallet', 'coinbase_wallet']) {
        expect(getVenue(id)?.bannerLogoUrl, id).toBeTruthy()
      }
    })

    it('the social feed/search filters select the right venues', () => {
      const feed = filterCatalog({ capabilities: ['social_feed'], tab: 'socials' })
      expect(feed.map((v) => v.id).sort()).toEqual([
        'bluesky',
        'devto',
        'discord',
        'facebook',
        'gmail',
        'hackernews',
        'instagram',
        'lemmy',
        'mastodon',
        'reddit',
        'slack',
        'spotify',
        'strava',
        'telegram',
        'twitter',
        'whatsapp',
        'youtube'
      ])
      const search = filterCatalog({ capabilities: ['social_search'], tab: 'socials' })
      expect(search.map((v) => v.id).sort()).toEqual([
        'devto',
        'hackernews',
        'lemmy',
        'mastodon',
        'reddit',
        'slack',
        'spotify',
        'twitter',
        'youtube'
      ])
    })

    it('renames X to just "X" and keeps the twitter venue id', () => {
      expect(getVenue('twitter')?.name).toBe('X')
    })

    it('matches venues by their primary AND extra provider types (deduped)', () => {
      const byType = (t: string) =>
        filterCatalog({ venueTypes: [t], tab: 'socials' }).map((v) => v.id).sort()
      // primary types (+ extras: Reddit is community-first but also a social
      // network; Bluesky/Mastodon/StockTwits are network-first but also
      // communities).
      expect(byType('social_network')).toEqual(['bluesky', 'facebook', 'instagram', 'lemmy', 'mastodon', 'reddit', 'twitter'])
      expect(byType('video_platform')).toEqual(['youtube'])
      expect(byType('music_platform')).toEqual(['spotify'])
      expect(byType('fitness_platform')).toEqual(['strava'])
      // Telegram (messaging) + X (social_network) also surface under Community;
      // Discord (community) also surfaces under Messaging.
      expect(byType('community')).toEqual([
        'bluesky',
        'devto',
        'discord',
        'hackernews',
        'lemmy',
        'mastodon',
        'reddit',
        'telegram',
        'twitter'
      ])
      expect(byType('messaging')).toEqual(['discord', 'gmail', 'slack', 'telegram', 'whatsapp'])
    })

    it('does not double-list a venue matching several selected types', () => {
      const both = filterCatalog({ venueTypes: ['community', 'messaging'], tab: 'socials' })
      const ids = both.map((v) => v.id)
      // union of the community and messaging sets — each venue once
      expect([...ids].sort()).toEqual([
        'bluesky',
        'devto',
        'discord',
        'gmail',
        'hackernews',
        'lemmy',
        'mastodon',
        'reddit',
        'slack',
        'telegram',
        'twitter',
        'whatsapp'
      ])
      expect(new Set(ids).size).toBe(ids.length)
    })
  })

  // The roadmap venues imported from the marketing site. They were browsable-only
  // (`coming_soon`) until each got an adapter; now every one is connectable and
  // wears BETA. `coming_soon` still renders the "Coming soon" chip, so a venue
  // left in it must never be connectable.
  describe('former coming-soon venues', () => {
    const ROADMAP = ['revolut', 'fidelity', 'bloomberg', 'tradingview', 'morningstar', 'looker', 'reuters', 'cnn', 'ap_news', 'argent', 'keplr', 'afp', 'nhk', 'emol', 'news24', 'mail_guardian', 'daily_nation', 'al_ahram']
    const soon = () => getCatalog().filter((v) => v.status === 'coming_soon')
    const roadmap = () => ROADMAP.map((id) => getVenue(id)!)

    it('lands each one on the tab its kind implies, with an icon and a banner', () => {
      const expected: Record<string, string[]> = {
        finance: ['revolut', 'fidelity', 'bloomberg', 'tradingview', 'morningstar'],
        data: ['looker'],
        services: ['reuters', 'cnn', 'ap_news'],
                wallets: ['argent', 'keplr']
      }
      for (const [tab, ids] of Object.entries(expected)) {
        const onTab = filterCatalog({ tab: tab as ConnectionsTab })
        for (const id of ids) {
          const v = getVenue(id)
          expect(v, id).toBeTruthy()
          expect(v?.status, id).toBe('available')
          expect(v?.available, id).toBe(true)
          expect(v?.beta, id).toBe(true)
          expect(v?.logoUrl, id).toBeTruthy()
          expect(v?.bannerLogoUrl, id).toBeTruthy()
          expect(onTab.some((x) => x.id === id), `${id} on ${tab}`).toBe(true)
        }
      }
    })

    it('leaves nothing coming soon, and never marks one connectable or BETA', () => {
      expect(soon().map((v) => v.id)).toEqual([])
      for (const v of soon()) {
        expect(v.available, v.id).toBe(false)
        expect(v.beta, v.id).toBe(false)
      }
    })

    // Every one of them was imported with its OWN icon and wide banner. A path
    // that does not match a bundled file resolves to null in silence — the card
    // falls back to a monogram and the detail header loses its cover — so assert
    // the whole set, not a sample.
    it('resolves a distinct icon and banner for every one of them', () => {
      const icons = new Set<string>()
      const banners = new Set<string>()
      for (const v of roadmap()) {
        expect(v.logoUrl, `${v.id} icon`).toBeTruthy()
        expect(v.bannerLogoUrl, `${v.id} banner`).toBeTruthy()
        icons.add(v.logoUrl!)
        banners.add(v.bannerLogoUrl!)
      }
      // No two venues may share an asset — a copy/paste in the JSON would show
      // one brand's mark on another's card.
      expect(icons.size).toBe(ROADMAP.length)
      expect(banners.size).toBe(ROADMAP.length)
    })

    it('gives the new facets their own capability instead of a market feed', () => {
      expect(getVenue('datadog')?.capabilities).toEqual(['observability'])
      expect(getVenue('grafana')?.capabilities).toEqual(['observability'])
      // Payments venues sit on Finance but move money — they must not advertise
      // market_data, which is what a plain data-only market venue derives.
      expect(getVenue('stripe')?.capabilities).toEqual(['payments'])
      expect(getVenue('plaid')?.capabilities).toEqual(['payments'])
      expect(getVenue('looker')?.capabilities).toEqual(['db_sql'])
      expect(getVenue('reuters')?.capabilities).toEqual(['news'])
      expect(getVenue('notion')?.capabilities).toEqual(['open_data'])
      expect(getVenue('slack')?.capabilities).toEqual(['social_feed', 'social_search'])
      // Fidelity is read through Plaid: holdings, never orders.
      expect(getVenue('fidelity')?.capabilities).not.toContain('trading')

      const payments = filterCatalog({ capabilities: ['payments'], tab: 'finance' })
      // The API connectors added seven more payments venues and two status/uptime ones
      // (api_connectors.json); they land on the same tabs and facets as the originals.
      expect(payments.map((v) => v.id).sort()).toEqual(
        ['adyen', 'chargebee', 'gocardless', 'mollie', 'paypal', 'paystack', 'plaid', 'razorpay', 'recurly', 'revolut', 'stripe', 'sumup', 'wise'].sort()
      )
      const obs = filterCatalog({ capabilities: ['observability'], tab: 'services' })
      expect(obs.map((v) => v.id).sort()).toEqual(
        ['betterstack', 'datadog', 'grafana', 'pagerduty', 'prometheus', 'sentry', 'statuspage'].sort()
      )
    })

    it('keeps the analytics venues off the Finance provider-type facet', () => {
      expect(FINANCE_VENUE_TYPES.some((vt) => vt.id === 'analytics')).toBe(false)
      expect(FINANCE_VENUE_TYPES.some((vt) => vt.id === 'payments')).toBe(true)
      expect(filterCatalog({ tab: 'data' }).every((v) => v.kind === 'db')).toBe(true)
    })
  })
})

// Venue types are addressed by DYNAMIC i18n keys (`venueTypeLabelKey(id)` builds
// `connections.catalog.venueTypes.${id}`), so the locale-parity suite — which
// scans for literal `t('…')` calls — cannot see them. A venue declaring a type
// nobody registered therefore reaches the UI as the raw key path, which is how
// ACLED shipped reading "connections.catalog.venueTypes.data_service".
describe('venue type registration', () => {
  const KNOWN = new Set(VENUE_TYPES.map((vt) => vt.id))

  it('registers every type the venue catalog actually uses', () => {
    for (const venue of getCatalog()) {
      expect(KNOWN, `${venue.id} declares venue_type "${venue.venue_type}"`).toContain(venue.venue_type)
    }
  })

  it('labels and describes every type in both locales', () => {
    for (const locale of ['en', 'es'] as const) {
      // Read from disk: importing a locale JSON in a test yields an AST, not data.
      const messages = JSON.parse(
        readFileSync(join(process.cwd(), `i18n/locales/${locale}/connections.json`), 'utf8')
      ) as { connections: { catalog: {
        venueTypes: Record<string, string>
        descriptions: { venueTypes: Record<string, string> }
      } } }
      const { venueTypes, descriptions } = messages.connections.catalog
      for (const id of KNOWN) {
        expect(venueTypes[id], `${locale}: missing label for "${id}"`).toBeTruthy()
        expect(descriptions.venueTypes[id], `${locale}: missing description for "${id}"`).toBeTruthy()
      }
    }
  })

  it('gives every type a facet-chip icon', () => {
    for (const id of KNOWN) expect(VENUE_TYPE_ICONS[id], `"${id}" has no icon`).toBeTruthy()
  })

  it('puts every type on a tab, so the provider filter can reach it', () => {
    // A type in no tab's facet set is invisible to the Provider-type filter
    // everywhere — the venue is still listed, but nothing narrows to it.
    const placed = new Set([
      ...FINANCE_VENUE_TYPES.map((vt) => vt.id),
      ...SOCIAL_VENUE_TYPES.map((vt) => vt.id),
      ...SERVICE_VENUE_TYPES.map((vt) => vt.id),
      ...AI_VENUE_TYPES.map((vt) => vt.id),
      // The Data and Wallets tabs filter by kind rather than by a type facet.
      'database',
      'spreadsheet',
      'analytics',
      'wallet'
    ])
    for (const id of KNOWN) expect(placed, `"${id}" belongs to no tab`).toContain(id)
  })

  it('gives every service venue a capability facet', () => {
    // deriveCapabilities switches on venue_type; an unhandled one falls through to
    // [], and the venue drops out of every capability filter without a word.
    for (const venue of getCatalog()) {
      if (venue.kind !== 'service') continue
      expect(venue.capabilities.length, `${venue.id} has no capability`).toBeGreaterThan(0)
    }
  })
})

describe('the AI tab', () => {
  /** The connectors the AI tab launched with, and what each one's models make. */
  const AI_VENUES: Record<string, { name: string; capabilities: string[] }> = {
    anthropic: { name: 'Claude', capabilities: ['ai_text'] },
    openai: { name: 'OpenAI', capabilities: ['ai_text', 'ai_image', 'ai_video'] },
    gemini: { name: 'Gemini', capabilities: ['ai_text', 'ai_image', 'ai_video'] },
    xai: { name: 'Grok', capabilities: ['ai_text', 'ai_image'] },
    deepseek: { name: 'DeepSeek', capabilities: ['ai_text'] },
    kimi: { name: 'Kimi', capabilities: ['ai_text'] },
    openrouter: { name: 'OpenRouter', capabilities: ['ai_text', 'ai_image'] },
    higgsfield: { name: 'Higgsfield', capabilities: ['ai_image', 'ai_video'] }
  }

  it('lists exactly the AI venues, and nothing else', () => {
    const ids = filterCatalog({ tab: 'ai' }).map((v) => v.id).sort()
    expect(ids).toEqual(Object.keys(AI_VENUES).sort())
  })

  it('makes every one connectable, with its own icon, banner and doc', () => {
    for (const [id, { name, capabilities }] of Object.entries(AI_VENUES)) {
      const v = getVenue(id)
      expect(v, id).toBeTruthy()
      expect(v!.name, id).toBe(name)
      expect(v!.kind, id).toBe('ai')
      expect(v!.available, `${id} needs a registry adapter`).toBe(true)
      expect(v!.capabilities, id).toEqual(capabilities)
      expect(v!.logoUrl, `${id} logo`).toBeTruthy()
      expect(v!.bannerLogoUrl, `${id} banner`).toBeTruthy()
      expect(v!.docs[0], `${id} doc`).toBeTruthy()
      expect(readFileSync(join(process.cwd(), 'app/assets/connections/docs', v!.docs[0]!), 'utf8').length).toBeGreaterThan(200)
      expect(tabForVenue(v!), id).toBe('ai')
    }
    const logos = Object.keys(AI_VENUES).map((id) => getVenue(id)!.logoUrl)
    const banners = Object.keys(AI_VENUES).map((id) => getVenue(id)!.bannerLogoUrl)
    expect(new Set(logos).size).toBe(logos.length)
    expect(new Set(banners).size).toBe(banners.length)
  })

  it('collects a key for every AI venue, Claude included', () => {
    for (const id of Object.keys(AI_VENUES)) {
      const keys = getVenue(id)!.auth.fields.map((f) => f.key)
      expect(keys, id).toContain('apiKey')
      expect(getVenue(id)!.links?.apiKey?.url, `${id} key portal`).toMatch(/^https:\/\//)
    }
    // Higgsfield's credential is two parts: key ID + secret.
    expect(getVenue('higgsfield')!.auth.fields.map((f) => f.key)).toEqual(['apiKey', 'secret'])
  })

  it('keeps AI out of the Finance tab and its facets', () => {
    const finance = filterCatalog({ tab: 'finance' })
    expect(finance.some((v) => v.kind === 'ai')).toBe(false)
    expect(FINANCE_VENUE_TYPES.some((vt) => AI_VENUE_TYPES.some((a) => a.id === vt.id))).toBe(false)
    expect(FINANCE_CAPABILITIES.some((c) => c.startsWith('ai_'))).toBe(false)
  })

  it('splits the tab by provider type and by what the models generate', () => {
    expect([...validVenueTypesFor([], [], [], 'ai')].sort()).toEqual(['generative_media', 'llm_provider', 'model_router'])
    expect([...validCapabilitiesFor([], [], [], 'ai')].sort()).toEqual(['ai_image', 'ai_text', 'ai_video'])
    const video = filterCatalog({ tab: 'ai', capabilities: ['ai_video'] }).map((v) => v.id).sort()
    expect(video).toEqual(['gemini', 'higgsfield', 'openai'])
    const routers = filterCatalog({ tab: 'ai', venueTypes: ['model_router'] }).map((v) => v.id)
    expect(routers).toEqual(['openrouter'])
  })

  it('surfaces AI venues from another tab\'s search', () => {
    const groups = searchOtherTabs('finance', 'claude')
    expect(groups.find((g) => g.tab === 'ai')?.venues.map((v) => v.id)).toEqual(['anthropic'])
  })
})

describe('BETA badge and logos', () => {
  it('only wears BETA where the catalog flags the venue as newly added', () => {
    for (const v of getCatalog()) {
      expect(v.beta, v.id).toBe(v.available && rawBeta(v.id))
    }
  })

  it('keeps long-standing venues plain and newly added ones on BETA', () => {
    for (const id of ['alpaca', 'oanda', 'binance', 'anthropic', 'gmail', 'google_sheets']) {
      expect(getVenue(id)?.beta, id).toBe(false)
    }
    for (const id of ['stripe', 'notion', 'grafana', 'bbc', 'trezor', 'uniswap', 'shopify', 'coingecko']) {
      expect(getVenue(id)?.beta, id).toBe(true)
    }
  })

  it('resolves a bundled logo for every venue', () => {
    for (const v of getCatalog()) expect(v.logoUrl, v.id).toBeTruthy()
  })
})

function rawBeta(id: string): boolean {
  const raw = JSON.parse(readFileSync(join(process.cwd(), 'app/assets/connections/connections_venues.json'), 'utf8'))
  return raw.venues.find((v: { id: string }) => v.id === id)?.beta === true
}
