// News outlets read from their OWN official RSS feeds — keyless service connectors.
//
// Each outlet below publishes public RSS/Atom feeds; a widget reads one with
// ctx.data.http({ url, as: 'text', cacheSeconds: 300 }) and parses the XML in the
// sandbox with DOMParser (recipe in docs/news_rss/NEWS_RSS.md). There is no Nitro proxy
// of our own: the generic open-HTTP proxy already enforces https, SSRF and size limits.
//
// Every URL here was fetched with the proxy's own user agent before it was listed, and
// test/live/live-news.test.ts re-checks that each one still answers with RECENT items:
// an outlet that quietly freezes its feed (CNN in 2023, NHK in 2026) must fail CI rather
// than serve week-old headlines. Outlets without a working public feed of their own
// (Reuters, AP, AFP, CNN, NHK…) are served by Google News' public RSS search pinned to
// the outlet's site, and say so in their description.

import { openDataProvider } from './lib/openData'
import type { MarketProvider } from './lib/types'

export interface NewsFeed {
  /** What the feed covers, as the outlet names it. */
  label: string
  url: string
  /** BCP-47 language of the headlines. */
  lang: string
}

export interface NewsOutlet {
  id: string
  name: string
  feeds: NewsFeed[]
  /** No working feed of its own: served by Google News RSS pinned to its site. */
  viaGoogleNews?: boolean
}

const f = (label: string, url: string, lang: string): NewsFeed => ({ label, url, lang })

/** The verified feeds. The first one of each outlet is its main/top-stories feed. */
export const NEWS_OUTLETS: NewsOutlet[] = [
  {
    id: 'bbc',
    name: 'BBC News',
    feeds: [
      f('Top stories', 'https://feeds.bbci.co.uk/news/rss.xml', 'en'),
      f('World', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'en'),
      f('Business', 'https://feeds.bbci.co.uk/news/business/rss.xml', 'en'),
      f('Technology', 'https://feeds.bbci.co.uk/news/technology/rss.xml', 'en')
    ]
  },
  { id: 'al_jazeera', name: 'Al Jazeera', feeds: [f('All news', 'https://www.aljazeera.com/xml/rss/all.xml', 'en')] },
  {
    id: 'deutsche_welle',
    name: 'Deutsche Welle',
    feeds: [
      f('All news (English)', 'https://rss.dw.com/rdf/rss-en-all', 'en'),
      f('Business (English)', 'https://rss.dw.com/xml/rss-en-bus', 'en'),
      f('All news (Spanish)', 'https://rss.dw.com/rdf/rss-sp-all', 'es')
    ]
  },
  {
    id: 'france24',
    name: 'France 24',
    feeds: [
      f('English', 'https://www.france24.com/en/rss', 'en'),
      f('Español', 'https://www.france24.com/es/rss', 'es'),
      f('Français', 'https://www.france24.com/fr/rss', 'fr')
    ]
  },
  {
    id: 'nytimes',
    name: 'The New York Times',
    feeds: [
      f('Home page', 'https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml', 'en'),
      f('World', 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml', 'en'),
      f('Business', 'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml', 'en')
    ]
  },
  {
    id: 'financial_times',
    name: 'Financial Times',
    feeds: [
      f('Home (international)', 'https://www.ft.com/rss/home/international', 'en'),
      f('World', 'https://www.ft.com/world?format=rss', 'en'),
      f('Markets', 'https://www.ft.com/markets?format=rss', 'en')
    ]
  },
  {
    id: 'scmp',
    name: 'South China Morning Post',
    feeds: [
      f('World', 'https://www.scmp.com/rss/91/feed/', 'en'),
      f('Business', 'https://www.scmp.com/rss/92/feed/', 'en')
    ]
  },
  {
    id: 'el_pais',
    name: 'El País',
    feeds: [
      f('Portada', 'https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada', 'es'),
      f('Economía', 'https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/economia/portada', 'es'),
      f('English edition', 'https://feeds.elpais.com/mrss-s/pages/ep/site/english.elpais.com/portada', 'en')
    ]
  },
  {
    id: 'le_monde',
    name: 'Le Monde',
    feeds: [
      f('À la une', 'https://www.lemonde.fr/rss/une.xml', 'fr'),
      f('International', 'https://www.lemonde.fr/international/rss_full.xml', 'fr'),
      f('Économie', 'https://www.lemonde.fr/economie/rss_full.xml', 'fr')
    ]
  },
  {
    id: 'times_of_india',
    name: 'The Times of India',
    feeds: [
      f('Top stories', 'https://timesofindia.indiatimes.com/rssfeedstopstories.cms', 'en'),
      f('Business', 'https://timesofindia.indiatimes.com/rssfeeds/1898055.cms', 'en')
    ]
  },
  {
    id: 'folha',
    name: 'Folha de S.Paulo',
    feeds: [
      f('Em cima da hora', 'https://feeds.folha.uol.com.br/emcimadahora/rss091.xml', 'pt'),
      f('Mundo', 'https://feeds.folha.uol.com.br/mundo/rss091.xml', 'pt'),
      f('Mercado', 'https://feeds.folha.uol.com.br/mercado/rss091.xml', 'pt')
    ]
  },
  {
    id: 'g1',
    name: 'g1',
    feeds: [
      f('Últimas notícias', 'https://g1.globo.com/rss/g1/', 'pt'),
      f('Economia', 'https://g1.globo.com/rss/g1/economia/', 'pt')
    ]
  },
  {
    id: 'clarin',
    name: 'Clarín',
    feeds: [
      f('Lo último', 'https://www.clarin.com/rss/lo-ultimo/', 'es'),
      f('Mundo', 'https://www.clarin.com/rss/mundo/', 'es'),
      f('Economía', 'https://www.clarin.com/rss/economia/', 'es')
    ]
  },
  {
    id: 'la_nacion',
    name: 'La Nación',
    feeds: [
      f('Últimas noticias', 'https://www.lanacion.com.ar/arc/outboundfeeds/rss/?outputType=xml', 'es'),
      f('Economía', 'https://www.lanacion.com.ar/arc/outboundfeeds/rss/category/economia/?outputType=xml', 'es')
    ]
  },
  { id: 'reforma', name: 'Reforma', feeds: [f('Portada', 'https://www.reforma.com/rss/portada.xml', 'es')] },
  {
    id: 'el_tiempo',
    name: 'El Tiempo',
    feeds: [
      f('Colombia', 'https://www.eltiempo.com/rss/colombia.xml', 'es'),
      f('Mundo', 'https://www.eltiempo.com/rss/mundo.xml', 'es'),
      f('Economía', 'https://www.eltiempo.com/rss/economia.xml', 'es')
    ]
  },
  { id: 'punch', name: 'Punch', feeds: [f('Latest news', 'https://rss.punchng.com/v1/category/latest_news', 'en')] },
  { id: 'premium_times', name: 'Premium Times', feeds: [f('Latest', 'https://www.premiumtimesng.com/feed', 'en')] },
  { id: 'africanews', name: 'Africanews', feeds: [f('All news', 'https://www.africanews.com/feed/rss', 'en')] },
  // ── Outlets with no working feed of their own: Google News' public RSS search,
  // filtered to the outlet's domain. Items carry the outlet's headline (suffixed
  // " - <Outlet>") and a news.google.com link that redirects to the article.
  gn('reuters', 'Reuters', 'reuters.com', 'en-US', 'US'),
  gn('ap_news', 'Associated Press', 'apnews.com', 'en-US', 'US'),
  gn('afp', 'AFP', 'afp.com', 'en-US', 'US'),
  gn('cnn', 'CNN', 'cnn.com', 'en-US', 'US'),
  gn('nhk', 'NHK World-Japan', 'nhk.or.jp/nhkworld', 'en-US', 'US'),
  gn('emol', 'Emol', 'emol.com', 'es-419', 'CL'),
  gn('news24', 'News24', 'news24.com', 'en-ZA', 'ZA'),
  gn('mail_guardian', 'Mail & Guardian', 'mg.co.za', 'en-ZA', 'ZA'),
  gn('daily_nation', 'Daily Nation', 'nation.africa', 'en-KE', 'KE'),
  gn('al_ahram', 'Ahram Online', 'english.ahram.org.eg', 'en-US', 'US')
]

/** A Google News RSS search pinned to one outlet's site, last 2 days. */
function gn(id: string, name: string, site: string, hl: string, gl: string): NewsOutlet {
  const lang = hl.split('-')[0]!
  const ceid = `${gl}:${hl === 'es-419' ? hl : lang}`
  const url = `https://news.google.com/rss/search?q=site:${site}+when:2d&hl=${hl}&gl=${gl}&ceid=${ceid}`
  return { id, name, viaGoogleNews: true, feeds: [f('Latest (via Google News)', url, lang)] }
}

function describeOutlet(o: NewsOutlet): string {
  const feeds = o.feeds.map((x) => `${x.label} [${x.lang}]: ${x.url}`).join(' · ')
  const source = o.viaGoogleNews
    ? `${o.name} headlines from Google News' public RSS search pinned to the outlet's site (keyless; ` +
      `the outlet publishes no working feed of its own). Titles end with " - ${o.name}" (strip it) and ` +
      'each link is a news.google.com redirect to the original article. '
    : `${o.name} headlines from the outlet's official RSS feeds (keyless). `
  return (
    source +
    `Feeds — ${feeds}. ` +
    "Read one with ctx.data.http({ url, as: 'text', cacheSeconds: 300 }) and parse res.text with " +
    "new DOMParser().parseFromString(res.text, 'text/xml'): items are <item> (RSS/RDF) or <entry> (Atom) with " +
    'title, link, pubDate/dc:date/updated and description. Show the headline, time and source and link to the ' +
    'article; do not republish full article text. Never poll faster than every 5 minutes.'
  )
}

export function newsOutletProvider(o: NewsOutlet): MarketProvider {
  return openDataProvider({ id: o.id, name: o.name, description: describeOutlet(o) })
}

/** One keyless provider per outlet, keyed by venue id. */
export const NEWS_PROVIDERS: Record<string, MarketProvider> = Object.fromEntries(
  NEWS_OUTLETS.map((o) => [o.id, newsOutletProvider(o)])
)
