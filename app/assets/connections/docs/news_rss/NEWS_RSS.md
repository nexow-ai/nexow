# News outlets (official RSS)

Headlines from the outlets' **own public RSS feeds** — keyless, no registration. These are
SERVICE connectors, not market feeds: read a feed with `ctx.data.http()` and parse the XML in
the widget, never `history()`/`subscribe()`.

## Read a feed

```js
const res = await ctx.data.http({ url: FEED_URL, as: 'text', cacheSeconds: 300 })
if (res.status !== 200) throw new Error(`Feed answered ${res.status}`)
const xml = new DOMParser().parseFromString(res.text, 'text/xml')
if (xml.querySelector('parsererror')) throw new Error('The feed is not valid XML')
const text = (el, sel) => el.querySelector(sel)?.textContent?.trim() ?? ''
const items = [...xml.querySelectorAll('item, entry')].map((el) => ({
  title: text(el, 'title'),
  // RSS: <link>url</link> · Atom: <link href="url"/>
  url: text(el, 'link') || el.querySelector('link')?.getAttribute('href') || '',
  // RSS pubDate · RDF dc:date · Atom updated/published
  published: new Date(text(el, 'pubDate') || el.getElementsByTagName('dc:date')[0]?.textContent || text(el, 'updated') || text(el, 'published')),
  summary: text(el, 'description') || text(el, 'summary')
}))
```

- **Formats differ**: RSS 2.0 (`<item>` + `pubDate`), RDF/RSS 1.0 (Deutsche Welle `rdf`
  feeds: `<item>` + `dc:date`) and Atom (`<entry>` + `updated`). The recipe covers all three.
  Namespaced tags (`dc:date`, `media:content`) need `getElementsByTagName('dc:date')`, not
  `querySelector`.
- `description` is often HTML (sometimes with an image): strip tags before showing it as text,
  and never inject it as HTML.
- Images: `media:content` / `media:thumbnail` (`url` attribute) or `enclosure` (`url`). They are
  external URLs — wrap them with `ctx.image()` before using them as a src.
- Several outlets at once: one `ctx.data.http` per feed, `Promise.allSettled`, then merge and
  sort by `published` (skip a feed that failed instead of blanking the widget).

## Rules

- **Headlines, not articles**: show title, time, outlet and a link to the original story. Do
  not republish full article text or bypass a paywall (FT, NYT, Le Monde…).
- `cacheSeconds: 300` and refresh no faster than every 5 minutes.
- A feed that answers 200 with no items, or only old items, means the outlet changed it:
  show "no recent headlines", not an empty widget.

## Feeds

| Outlet | Feed | Lang | URL |
|---|---|---|---|
| `bbc` BBC News | Top stories | en | https://feeds.bbci.co.uk/news/rss.xml |
|  | World | en | https://feeds.bbci.co.uk/news/world/rss.xml |
|  | Business | en | https://feeds.bbci.co.uk/news/business/rss.xml |
|  | Technology | en | https://feeds.bbci.co.uk/news/technology/rss.xml |
| `al_jazeera` Al Jazeera | All news | en | https://www.aljazeera.com/xml/rss/all.xml |
| `deutsche_welle` Deutsche Welle | All news (English) | en | https://rss.dw.com/rdf/rss-en-all |
|  | Business (English) | en | https://rss.dw.com/xml/rss-en-bus |
|  | All news (Spanish) | es | https://rss.dw.com/rdf/rss-sp-all |
| `france24` France 24 | English | en | https://www.france24.com/en/rss |
|  | Español | es | https://www.france24.com/es/rss |
|  | Français | fr | https://www.france24.com/fr/rss |
| `nytimes` The New York Times | Home page | en | https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml |
|  | World | en | https://rss.nytimes.com/services/xml/rss/nyt/World.xml |
|  | Business | en | https://rss.nytimes.com/services/xml/rss/nyt/Business.xml |
| `financial_times` Financial Times | Home (international) | en | https://www.ft.com/rss/home/international |
|  | World | en | https://www.ft.com/world?format=rss |
|  | Markets | en | https://www.ft.com/markets?format=rss |
| `scmp` South China Morning Post | World | en | https://www.scmp.com/rss/91/feed/ |
|  | Business | en | https://www.scmp.com/rss/92/feed/ |
| `el_pais` El País | Portada | es | https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada |
|  | Economía | es | https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/economia/portada |
|  | English edition | en | https://feeds.elpais.com/mrss-s/pages/ep/site/english.elpais.com/portada |
| `le_monde` Le Monde | À la une | fr | https://www.lemonde.fr/rss/une.xml |
|  | International | fr | https://www.lemonde.fr/international/rss_full.xml |
|  | Économie | fr | https://www.lemonde.fr/economie/rss_full.xml |
| `times_of_india` The Times of India | Top stories | en | https://timesofindia.indiatimes.com/rssfeedstopstories.cms |
|  | Business | en | https://timesofindia.indiatimes.com/rssfeeds/1898055.cms |
| `folha` Folha de S.Paulo | Em cima da hora | pt | https://feeds.folha.uol.com.br/emcimadahora/rss091.xml |
|  | Mundo | pt | https://feeds.folha.uol.com.br/mundo/rss091.xml |
|  | Mercado | pt | https://feeds.folha.uol.com.br/mercado/rss091.xml |
| `g1` g1 | Últimas notícias | pt | https://g1.globo.com/rss/g1/ |
|  | Economia | pt | https://g1.globo.com/rss/g1/economia/ |
| `clarin` Clarín | Lo último | es | https://www.clarin.com/rss/lo-ultimo/ |
|  | Mundo | es | https://www.clarin.com/rss/mundo/ |
|  | Economía | es | https://www.clarin.com/rss/economia/ |
| `la_nacion` La Nación | Últimas noticias | es | https://www.lanacion.com.ar/arc/outboundfeeds/rss/?outputType=xml |
|  | Economía | es | https://www.lanacion.com.ar/arc/outboundfeeds/rss/category/economia/?outputType=xml |
| `reforma` Reforma | Portada | es | https://www.reforma.com/rss/portada.xml |
| `el_tiempo` El Tiempo | Colombia | es | https://www.eltiempo.com/rss/colombia.xml |
|  | Mundo | es | https://www.eltiempo.com/rss/mundo.xml |
|  | Economía | es | https://www.eltiempo.com/rss/economia.xml |
| `punch` Punch | Latest news | en | https://rss.punchng.com/v1/category/latest_news |
| `premium_times` Premium Times | Latest | en | https://www.premiumtimesng.com/feed |
| `africanews` Africanews | All news | en | https://www.africanews.com/feed/rss |

Not available as connectors (no working public feed): Reuters, AP News, AFP, CNN, NHK, News24,
Mail & Guardian, Daily Nation, Al-Ahram, Emol. For Reuters/AP/AFP headlines, the `gdelt`
connector can filter by source with `domain:reuters.com` in its query.
