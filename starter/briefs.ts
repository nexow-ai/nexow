/**
 * WHAT THE EXAMPLES ARE ASKED FOR.
 *
 * These are the prompts that get sent, verbatim, to the real codegen loop — so they are
 * also the conversation a new user reads in the widget's chat tab. Written the way a
 * person actually types: what they want and why, not a specification.
 *
 * Each brief is a REAL multi-turn build. Turn one asks for the widget; the follow-ups
 * push it somewhere better, the way anyone iterates. Every turn that produces code
 * becomes a version, so the rail a user scrolls is the genuine history of the thing.
 *
 * THE CONSTRAINT BEHIND ALL OF THEM: they are built with NO CONNECTIONS attached, which
 * is what a brand-new account has. Whatever comes out therefore runs on someone's first
 * day, before they have connected anything. An example that opens on "Connect OANDA" is
 * worse than an empty canvas.
 *
 * ONE EXAMPLE PER KEYLESS VENUE. Everything a new account can already read — the
 * open-data venues (Open-Meteo, USGS, Frankfurter, World Bank, Wikipedia, Wikidata,
 * Overpass, Nominatim, OpenSky, Nager.Date, GDELT, the public-APIs directory), the
 * keyless market venues (Binance, Kraken, KuCoin, OKX, Bybit, BitMEX, Deribit,
 * Hyperliquid, CCXT, LMAX, Jupiter, Curve, PancakeSwap), the prediction markets
 * (Polymarket, Kalshi, PredictIt) and the keyless social venues (Hacker News, Bluesky,
 * Mastodon, Lemmy, DEV) — gets one finished widget that shows what that venue is FOR.
 * A venue nobody has an example for may as well not be in the catalogue: the point of
 * the pack is that the first thing a user sees is the range of what this app reads.
 *
 * So these are deliberately not small demos. Every brief pushes past "fetch and list" into
 * the thing that makes the data worth looking at — a cross-section, a divergence, a
 * curve, a map, a comparison — and into how the user TOUCHES it: selections that
 * persist, brushing, pinning, keyboard paths, events emitted onto the widget bus for a
 * wired neighbour to pick up.
 */

export interface StarterBrief {
  /** Folder name under starter/widgets, and the manifest key. */
  slug: string
  /** What the widget is CALLED. Falls back to a title-cased slug, which is fine for
   *  `world-clock` and wrong for `fx-converter` ("Fx Converter") — so name it here.
   *  The title is frozen into the published payload, so a correction only reaches
   *  installed copies with the next real version. */
  title?: string
  /** Discovery metadata carried onto the published listing. */
  description: string
  category: string
  tags: string[]
  /** Reference docs worth pulling — the model still decides whether to read them. */
  venues: string[]
  /** The conversation. One entry per user turn, in order. */
  turns: string[]
}

export const BRIEFS: StarterBrief[] = [
  {
    slug: 'world-clock',
    title: 'World clock',
    description: 'The time in several cities at once, with a day/night ring and a working-hours overlap bar.',
    category: 'utility',
    tags: ['time', 'timezones', 'clock'],
    venues: [],
    turns: [
      'A world clock: the current time in a handful of cities at once — London, New York, Tokyo, Sydney to start — each with its date and how far ahead or behind it is from me. No network calls, just the browser\'s own timezone support. Make it readable at a glance from across the room.',
      'Let me add and remove cities myself, and remember which ones I picked between reloads. A small search box that matches on city name is enough.',
      'Add a subtle day/night indicator per city so I can see at a glance who is asleep, and a thin bar showing the hours where all my cities overlap in normal working hours.'
    ]
  },
  {
    slug: 'weather-forecast',
    title: 'Weather forecast',
    description: 'Current conditions and a seven-day outlook for any city, from Open-Meteo. No key needed.',
    category: 'weather',
    tags: ['weather', 'forecast', 'open-meteo'],
    venues: ['open_meteo'],
    turns: [
      'Weather for a city I choose: what it is doing right now — temperature, what it feels like, wind, humidity — and the next seven days as a row of days with high/low and a condition icon. Use Open-Meteo so it works with nothing connected.',
      'Add a city search that resolves the name to coordinates, and remember my last city. If the search finds nothing, say so instead of silently doing nothing.',
      'Put an hourly temperature curve for the next 24 hours under the current conditions, with a marker on now, and make the whole thing degrade gracefully if the forecast call fails.'
    ]
  },
  {
    slug: 'earthquakes-map',
    title: 'Earthquakes map',
    description: 'Every earthquake of the last 24 hours on a live map, sized by magnitude, from the USGS feed.',
    category: 'science',
    tags: ['earthquakes', 'map', 'usgs'],
    venues: ['usgs_earthquake'],
    turns: [
      'A map of every earthquake in the last 24 hours from the USGS feed, each one a circle sized and coloured by magnitude. Use the built-in map tiles. I want to be able to pan and zoom around it.',
      'Clicking a quake should show its magnitude, depth, place and how long ago it was. Add a list beside the map, strongest first, and clicking a row should fly the map to it.',
      'Let me switch the window between the last hour, day and week, and show a count and the strongest magnitude for whatever window is selected.'
    ]
  },
  {
    slug: 'air-quality',
    title: 'Air quality',
    description: 'Live air quality for a city — AQI, the pollutant driving it, and the last 24 hours as a trend.',
    category: 'weather',
    tags: ['air quality', 'pollution', 'health'],
    venues: ['open_meteo', 'openaq'],
    turns: [
      'Air quality where I am: the current index as a big number with the usual colour scale and what it actually means in words, plus the individual pollutants behind it. Open-Meteo\'s air-quality API needs no key.',
      'Add the last 24 hours as a small trend line under the number, and name which pollutant is driving the index right now.',
      'Let me pick a different city, remember it, and show when the reading was taken — a stale number with no timestamp is worse than no number.',
      'On first load it currently shows an empty box asking me to enter a city, which is a poor first impression. Load a sensible default city straight away — try my own location first and fall back to a well-known one if that is not available — so there is always something on screen.',
      'Two bugs. The six pollutant tiles all show a dash instead of a number, so PM2.5, PM10, O3, NO2, SO2 and CO are never populated — check you are requesting those hourly fields and reading the value for the current hour. And the timestamp reads "Reading from Aug 13, 02:00 PM · -6375 min ago": a negative age means the reading time is being parsed wrong (Open-Meteo returns local times without a zone when timezone=auto). Show the real reading time and a sane age, and if the age cannot be worked out, say nothing rather than something impossible.'
    ]
  },
  {
    slug: 'crypto-candles',
    title: 'Crypto candles',
    description: 'A live candlestick chart for any pair on Binance public data, with a 24h change badge.',
    category: 'markets',
    tags: ['crypto', 'chart', 'candles'],
    venues: ['binance'],
    turns: [
      'A candlestick chart of BTCUSDT on Binance, which works without any key. Show the last few hundred candles with volume underneath and the 24-hour change as a badge next to the price.',
      'Let me switch the timeframe (1m, 5m, 1h, 4h, 1d) and the pair, and keep my choice between reloads. Subscribe to live updates so the last candle moves.',
      'The chart should keep working when the screen has been in the background — refetch on resume rather than showing a gap.'
    ]
  },
  {
    slug: 'fx-converter',
    title: 'FX converter',
    description: 'Convert between currencies at ECB reference rates, with a rate history chart. Keyless.',
    category: 'markets',
    tags: ['currency', 'fx', 'converter'],
    venues: ['frankfurter'],
    turns: [
      'A currency converter using the ECB reference rates from Frankfurter — pick two currencies and an amount, get the converted value and the rate used, with the date the rates are from.',
      'Add a chart of that pair\'s rate over the last 90 days under the converter, and a swap button that flips the two currencies.',
      'Remember my last pair and amount, and handle a weekend or holiday gracefully — the ECB does not publish every day and the widget should say which day it is quoting.'
    ]
  },
  {
    slug: 'prediction-markets',
    title: 'Prediction markets',
    description: 'The most active Polymarket prediction markets and what the crowd currently believes. Keyless.',
    category: 'markets',
    tags: ['prediction markets', 'polymarket', 'odds'],
    venues: ['polymarket'],
    turns: [
      'The most active prediction markets on Polymarket right now: the question, the current probability of each outcome as a percentage, and the volume. Public data, no key.',
      'Sort by volume, show the top outcome as a filled bar so the probabilities are readable at a glance, and let me search the questions.',
      'Refresh on a sensible interval, show when it last updated, and render a real message when the API returns nothing rather than an empty box.'
    ]
  },
  {
    slug: 'world-bank-macro',
    title: 'World Bank macro',
    description: 'Any World Bank indicator, for any country, as a long-run chart. Keyless.',
    category: 'economy',
    tags: ['world bank', 'economics', 'indicators'],
    venues: ['world_bank'],
    turns: [
      'A chart of a World Bank indicator over time for a country I pick — start with GDP per capita for Spain. The World Bank API is keyless.',
      'Let me choose from a short list of the indicators people actually want (GDP per capita, inflation, unemployment, life expectancy, population, CO2 per capita) and switch country, remembering both.',
      'Let me compare two countries on the same axes, and label the latest value for each series so the chart answers the question without hovering.'
    ]
  },
  {
    slug: 'notes-board',
    title: 'Notes board',
    description: 'Sticky notes that survive reloads and follow your account across devices.',
    category: 'productivity',
    tags: ['notes', 'todo', 'sticky'],
    venues: [],
    turns: [
      'A sticky-note board: add a note, edit it in place, delete it. Notes have to survive a reload — use the widget\'s durable per-item storage, one key per note, not one big blob.',
      'Add colours for the notes and let me tick a note as done, keeping done ones at the bottom in a dimmer style.',
      'Show a count of open notes in the corner, and make the empty state say how to add the first one instead of being blank.'
    ]
  },
  {
    slug: 'on-this-day',
    title: 'On this day',
    description: 'What happened on this date in history, from Wikipedia, with pictures. Keyless.',
    category: 'reference',
    tags: ['wikipedia', 'history', 'reading'],
    venues: ['wikipedia'],
    turns: [
      'What happened on today\'s date in history, from Wikipedia\'s on-this-day feed: the year, what happened, and a link through to the article. Keyless.',
      'Show a thumbnail where the entry has one, and let me switch between events, births and deaths.',
      'Let me step to another date with a small date picker, and keep it readable when an entry has no image — the layout should not jump.'
    ]
  },

  // -------------------------------------------------------------------------
  // DERIVATIVES — the keyless derivatives venues, each showing the number that
  // venue is actually consulted for: funding, open interest, implied vol, basis.
  // -------------------------------------------------------------------------
  // BitMEX SETTLED ITS DERIVATIVES in September 2026 — /api/v1/instrument answers
  // 489 Settled, 7 Delisted and only SPOT still Open (XBT_USDT, ETH_USDT, SOL_USDT,
  // XRP_USDT, XAUT_USDT, RLUSD_USDT, BMEX_USDT). Spot instruments carry no
  // `fundingRate` at all, so the funding radar this brief used to ask for renders a
  // board of blank cells against a live venue — the exact "advertises what it cannot
  // deliver" failure the pack exists to prevent. The ask is now what BitMEX IS.
  //
  // The slug stays `bitmex-funding`: it is the folder name, the manifest key and the
  // widget_templates row, and renaming it means retiring one curated row and adding
  // another (service-role) rather than rebuilding a widget. Worth doing as its own
  // curation change; not worth coupling to this one.
  {
    slug: 'bitmex-funding',
    title: 'BitMEX spot board',
    description: 'Every pair BitMEX still lists, live, next to the archive of the derivatives it settled. Keyless.',
    category: 'markets',
    tags: ['spot', 'bitmex', 'crypto', 'markets'],
    venues: ['bitmex'],
    turns: [
      'A board of every instrument BitMEX currently lists — read /api/v1/instrument/active and show only the ones whose state is Open, which today is the seven spot pairs (XBT_USDT, ETH_USDT, SOL_USDT, XRP_USDT, XAUT_USDT, RLUSD_USDT, BMEX_USDT). Last price, 24h change, 24h volume. Derive the list from the venue rather than hardcoding it, because that list is exactly what changed. BitMEX public market data needs no key, so this has to work with nothing connected.',
      'Clicking a pair opens a chart strip underneath it — /trade/bucketed candles for that symbol, with a 1h/1d toggle. Note that BitMEX stamps a bucket with the instant it CLOSED, so shift each candle back one bin or every point sits one period late.',
      'BitMEX settled its perpetuals and futures in September 2026, and that archive is still readable: add a second tab that lets me pick a settled contract (XBTUSD, ETHUSD and the rest, from /api/v1/instrument with state Settled) and chart its history up to the settlement, with the settlement date and final price called out. Make the two shapes obvious — a live spot pair is underscored, a settled contract is concatenated.',
      'Add a filter box, keep the selected pair, the tab and the filter across reloads, refresh a couple of times a minute with a discreet "updated 34s ago", and if BitMEX answers with nothing or an error, say what happened in the widget instead of leaving a blank board.',
      'When I pick a pair, broadcast the symbol on the widget bus so a chart wired to this one follows along. And make it readable at half width — drop to the columns that matter when it gets narrow rather than scrolling sideways.'
    ]
  },
  {
    slug: 'bybit-open-interest',
    title: 'Open interest pulse',
    description: 'Open interest against price on Bybit perpetuals, with the long/short ratio and where they diverge. Keyless.',
    category: 'analytics',
    tags: ['open interest', 'bybit', 'perpetuals', 'positioning'],
    venues: ['bybit'],
    turns: [
      'Open interest against price for Bybit\'s USDT perpetuals: pick a symbol, start with BTCUSDT, chart the last few days of price with open interest underneath, and show current funding, 24h volume and how much OI changed over the window. Bybit\'s v5 public endpoints are keyless.',
      'Add the long/short account ratio from Bybit\'s public endpoint as a third strip, and mark on the chart where OI rose while price fell (shorts building) versus OI rising with price (longs building) — that divergence is the entire reason to look at this.',
      'Let me switch symbol and window (4h, 1d, 7d, 30d) and remember both, with a small search over the tradable USDT perps instead of a hardcoded list.',
      'Make the numbers legible: humanised open interest (1.24B, not 1240000000), a signed and coloured delta badge, and a crosshair tooltip giving me price, OI and funding at the hovered time.',
      'Robustness pass: a symbol with no OI history should say so, polling should stop while the widget is off-screen and refetch on resume, and a rate limit from Bybit should show as a wait, not an exception.',
      'Small thing that makes it look unfinished: on the 4h and 1d windows every x-axis tick reads the same date ("Aug 15" six times), because the labels are dates on an intraday series. Show the time of day when the window is intraday and the date when it spans days, and never repeat the same label twice in a row.'
    ]
  },
  {
    slug: 'deribit-options',
    title: 'Options smile',
    description: 'The BTC and ETH volatility smile and term structure from Deribit, with open interest by strike. Keyless.',
    category: 'markets',
    tags: ['options', 'volatility', 'deribit', 'smile'],
    venues: ['deribit'],
    turns: [
      'A volatility smile for Deribit BTC options: pick an expiry, plot implied volatility against strike for calls and puts, and mark the current index price. Deribit\'s public API is keyless — `/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option` gives every contract with its mark IV and open interest, and `/api/v2/public/get_index_price?index_name=btc_usd` the spot index.',
      'Put the term structure beside it: ATM implied vol per expiry, nearest first, so I can see whether the front is bid relative to the back. Let me switch the underlying between BTC and ETH.',
      'Show the numbers a trader actually reads: DVOL, 24h option volume, total open interest for the chosen expiry, and the put/call open-interest split as a bar.',
      'Hovering a point should give me the instrument name, strike, mark IV, delta and open interest; clicking it pins it to a small watch list under the chart that survives a reload.',
      'Degrade honestly: an expiry with too few quoted strikes to draw a smile should say that rather than drawing a jagged line through three points, and if Deribit is unreachable keep the last good data with a stale badge.',
      'The DVOL tile is permanently empty because it reads `get_index_price?index_name=dvol_btc`, and that is not an index name Deribit knows. DVOL has its own endpoint: `/api/v2/public/get_volatility_index_data?currency=BTC&start_timestamp=…&end_timestamp=…&resolution=3600`, which returns OHLC rows (I get 35.02 for BTC right now). Read the latest close into the tile, and show a small line of the last day beside it rather than a bare number.'
    ]
  },
  {
    slug: 'okx-basis',
    title: 'Basis curve',
    description: 'Annualised futures basis across the whole OKX curve — spot, perp and every dated future. Keyless.',
    category: 'markets',
    tags: ['basis', 'futures', 'okx', 'contango'],
    venues: ['okx'],
    turns: [
      'Start simple: BTC on OKX, spot price next to the perpetual\'s mark price, and the annualised premium of the perp over spot as one big number. OKX\'s public v5 endpoints are keyless — `/api/v5/market/ticker?instId=BTC-USDT` for spot and `/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP` for the perp.',
      'Now the whole curve: pull every dated BTC future OKX lists (`/api/v5/public/instruments?instType=FUTURES&uly=BTC-USD`) and plot each contract\'s annualised premium over spot against its days to expiry, with the perp on the same axes as the zero-expiry point.',
      'Let me switch the underlying (BTC, ETH, SOL) and show the perp\'s current funding rate next to the curve, since funding is the perp\'s version of the same number.',
      'Add a history panel: pick a contract from the curve and chart its annualised basis over the last 30 days against price, so I can watch contango steepen or collapse.',
      'Persist the underlying and the selected contract. Refresh every minute with a visible timestamp, and if a coin has no dated futures listed, draw what exists and say the rest plainly.',
      'Presentation pass: label the curve points with their contract codes without the labels colliding, colour contango and backwardation differently, and keep it readable in a small tile.',
      'Two things are wrong with what I am looking at. The perp is plotted on the annualised axis at -19.26%, but a perpetual has no expiry, so annualising its premium means dividing by a made-up number of days — show the perp as its raw premium in basis points plus the funding-implied annual rate (which right now says +7.3%/yr, the opposite sign), and keep it off the dated curve or clearly separated from it. And the near labels are stacked on top of each other: THIS_WEEK, THIS_MONTH, NEXT_MONTH and the quarters overlap into an unreadable clump. Label the points with their expiry DATE rather than OKX\'s alias codes, and lay the labels out so they never overlap — drop or stagger them if the tile is too narrow.'
    ]
  },

  // -------------------------------------------------------------------------
  // EXCHANGES — the keyless spot venues: microstructure, breadth, dispersion.
  // -------------------------------------------------------------------------
  {
    slug: 'kraken-orderbook',
    title: 'Order book depth',
    description: 'A live Kraken order book — depth, spread, imbalance and the trade tape beside it. Keyless.',
    category: 'trading',
    tags: ['order book', 'depth', 'kraken', 'microstructure'],
    venues: ['kraken'],
    turns: [
      'A live order book for Kraken spot: XBT/USD, bids and asks as a depth chart around the mid, the spread in both absolute terms and basis points, and a ladder of the nearest levels with cumulative size. Kraken\'s public data is keyless.',
      'Add a book-imbalance meter — how much size is bid versus offered inside a band I can set — and a recent-trades tape beside the ladder, colouring buys and sells.',
      'Let me change the pair and the depth band, remembering both, and poll fast enough to feel alive without hammering Kraken; a second or two is plenty.',
      'Overlay a small price line built from the trade tape so I can see where price went while the book moved, and mark the largest resting order on each side.',
      'Make it safe in the corner of a dashboard: pause polling when the screen is hidden and resume cleanly, keep the last book on screen with a stale badge when a poll fails, and stop the ladder reflowing so much that it flickers.'
    ]
  },
  {
    slug: 'kucoin-screener',
    title: 'Market screener',
    description: 'Every KuCoin spot market screened by move, volume and quote, with sparklines and pinning. Keyless.',
    category: 'markets',
    tags: ['screener', 'kucoin', 'movers', 'breadth'],
    venues: ['kucoin'],
    turns: [
      'A screener over every KuCoin spot market: symbol, last price, 24h change and 24h volume in the quote currency, sorted so the movers are at the top. KuCoin\'s public ticker endpoint returns them all in one call and needs no key.',
      'Let me filter by quote currency (USDT, USDC, BTC), by a minimum volume so I am not reading dead pairs, and search by symbol — and remember the filters.',
      'Add a sparkline per row from the last 24 hourly candles, fetched only for the rows actually on screen so we do not fire a hundred requests at once.',
      'Give me a gainers/losers split as a second view, and a summary line at the top: how many pairs are up, how many down, and the median move — a one-glance read of the market\'s mood.',
      'Clicking a row pins it: pinned pairs stay at the top across reloads, and the click also emits the symbol on the widget bus so a chart wired to this can follow. An empty result should name the filter that is hiding everything.',
      'It never finishes painting. KuCoin lists about 1,400 pairs and the table builds every one of them in a single pass, so the widget cannot even produce a thumbnail — the capture times out after 30 seconds. Render only what is actually on screen: cap the table to the top rows for the current sort, page or virtualise the rest, keep the true total in the summary line, and keep the sparklines lazy so they only draw for visible rows.'
    ]
  },
  {
    slug: 'ccxt-spread',
    title: 'Cross-exchange spread',
    description: 'One pair priced simultaneously on five keyless exchanges, with the dispersion charted over time.',
    category: 'analytics',
    tags: ['arbitrage', 'spread', 'ccxt', 'exchanges'],
    venues: ['ccxt', 'kraken', 'okx', 'kucoin', 'bybit'],
    turns: [
      'Compare one pair across exchanges: BTC/USDT priced at the same moment through CCXT\'s unified interface, Kraken, OKX, KuCoin and Bybit — all keyless — one row per venue with last price, its difference from the cross-venue median in basis points, and who is highest and lowest right now.',
      'Chart the dispersion over time: max minus min across venues, in basis points, over the last day, so I can see when they disagree and by how much.',
      'Let me change the pair, and be honest about symbol vocabulary — each venue spells the same pair differently, so show the actual symbol used under each venue name.',
      'Handle a venue being down or simply not listing the pair: drop it from the calculation, grey the row with the reason, and never let one failing venue blank the widget.',
      'Refresh on an interval I can pause, remember the pair, and sort rows by price so the cheapest venue is always at the top with the gap to the dearest spelled out in both basis points and the quote currency.',
      'Two things about the first thirty seconds. The dispersion chart sits on "Collecting history…" because it only plots samples taken since the widget opened — seed it from each venue\'s recent one-minute candles so there is a real line immediately, then keep extending it live. And the CCXT row shows the adapter\'s raw error ("Set an Exchange ID on this CCXT connection") because CCXT alone needs a connection naming which exchange it should speak to — no key, just a choice. Make that row a friendly invitation instead: say what CCXT is, that adding it takes one dropdown and no credentials, and keep the other four venues working meanwhile.'
    ]
  },
  {
    slug: 'lmax-fx',
    title: 'FX tick tape',
    description: 'Live FX and metals from LMAX public market data — spreads, a tape, and candles built from ticks.',
    category: 'markets',
    tags: ['fx', 'lmax', 'spread', 'ticks'],
    venues: ['lmax', 'lmax_digital'],
    turns: [
      'A live FX tape from LMAX\'s public market data — EUR/USD, GBP/USD, USD/JPY and gold — with the current price, the spread in pips, and the direction of the last tick. LMAX\'s public data API is keyless.',
      'Build one-minute candles from the stream for whichever instrument I select and chart them live. LMAX serves no candle history, so be upfront in the UI that the chart starts when the widget opens rather than pretending to have a past.',
      'Add a spread meter per instrument: the current spread against its rolling average since the widget opened, so I can see the moment the market goes thin.',
      'Let me choose which instruments are on the tape from what LMAX lists, including their crypto venue, and remember both my picks and the selected instrument.',
      'Make it survive a bad connection: show a reconnecting state if the stream drops, resume without losing the candles built so far, and cap how much it keeps in memory so it can stay open all day.',
      'I opened it on a Saturday and got three dashes, an empty chart and the words "Session Closed" — technically true, useless to look at. FX is shut every weekend, so that is the state a new user is most likely to meet first. Make the closed state the informative one: keep the last prices and spreads seen (durably, so they survive a reload) and show them labelled with when they were taken, count down to the next session open, and say in one line why there is no live tape rather than leaving the panel blank. When the session opens it should come alive on its own without me reloading.'
    ]
  },

  // -------------------------------------------------------------------------
  // ON-CHAIN — DEX and on-chain venues, which read nothing like a CEX.
  // -------------------------------------------------------------------------
  {
    slug: 'hyperliquid-perps',
    title: 'Perp DEX desk',
    description: 'Every Hyperliquid perpetual with funding, open interest and oracle premium, and a chart per coin.',
    category: 'markets',
    tags: ['hyperliquid', 'perpetuals', 'on-chain', 'funding'],
    venues: ['hyperliquid'],
    turns: [
      'A desk view of Hyperliquid\'s perpetual markets: every coin with mark price, 24h change, funding rate, open interest and the premium to the oracle price, sorted by open interest. Hyperliquid\'s info API is keyless.',
      'Clicking a coin charts it — candles with the funding rate as a strip underneath — and let me switch the interval.',
      'Add a "what changed" strip: biggest movers by funding, by open-interest change and by price over the last day, as three short lists.',
      'Let me search and pin coins, remember the pins and the selected coin, and refresh on an interval with a last-updated stamp.',
      'Robustness and polish: survive the info endpoint returning a shape we did not expect, keep the layout stable while loading with skeleton rows rather than a jumping table, and show funding annualised as well as raw so it is comparable to a centralised venue.'
    ]
  },
  {
    slug: 'jupiter-solana',
    title: 'Solana token desk',
    description: 'Solana token prices from Jupiter plus a live price-impact curve for any size. Keyless, no wallet.',
    category: 'markets',
    tags: ['solana', 'jupiter', 'liquidity', 'slippage'],
    venues: ['jupiter'],
    turns: [
      'A Solana token desk on Jupiter: price, 24h change and a chart for SOL, JUP, BONK and a couple of majors, keyless and with no wallet connected. Let me switch which token is charted.',
      'Add a swap-quote simulator: for the selected token against USDC, quote $100, $1k, $10k and $100k and show the price impact of each, so I can see how deep the liquidity really is.',
      'Let me paste any token mint address to add it to the list, resolving its symbol and icon, and remember what I added.',
      'Chart the price-impact curve rather than four numbers — size on one axis, impact on the other — and mark where impact crosses 1%.',
      'Make failures legible: an unknown mint, a token with no route, a rate-limited quote — each should say what happened in place, and the widget must keep working for the tokens that do resolve.',
      'The liquidity-impact panel is wrong: it draws a flat line at about 99% for every size from $500 to $500K, which would mean the pool is empty. The effective price is being computed from the quote\'s RAW base-unit amounts without adjusting for token decimals (SOL has 9, USDC has 6), so it is off by a factor of a thousand. Simplest fix: use Jupiter\'s own `priceImpactPct` from the quote response — it is a decimal fraction, 0.0000159 for $500 and 0.0000909 for $100K right now, so multiply by 100 for a percentage — and only fall back to computing it yourself if that field is missing, with the decimals applied. While you are in there, the size labels collide at the right-hand end of the axis.'
    ]
  },
  {
    slug: 'curve-peg',
    title: 'Stablecoin peg watch',
    description: 'How far each major stablecoin is from $1, now and over the last months, from Curve. Keyless.',
    category: 'analytics',
    tags: ['stablecoins', 'peg', 'curve', 'defi'],
    venues: ['curve_finance'],
    turns: [
      'A peg watch for stablecoins on Curve\'s keyless price data: USDT, USDC, DAI, crvUSD and a couple of others against $1, with today\'s deviation in basis points and a 30-day line each.',
      'Rank them by their worst deviation over the window rather than by where they are right now, and mark the biggest depeg moment on each line with its date and size.',
      'Add a pair view: pick two of them and chart the actual exchange rate between them inside a Curve pool, which is where a depeg shows up first.',
      'Let me change the window (7d, 30d, 90d, 1y) and remember it, and give me a deviation threshold I can set — anything outside it gets flagged in the list.',
      'Presentation and failure pass: the sparklines have to stay legible when the tile is small, a coin Curve does not track should be dropped with a note rather than plotted as zero, and the widget should always say when it last refreshed.'
    ]
  },
  {
    slug: 'pancakeswap-tokens',
    title: 'BSC token explorer',
    description: 'Token prices and charts across PancakeSwap-indexed chains, with a normalised comparison mode.',
    category: 'markets',
    tags: ['pancakeswap', 'bnb chain', 'tokens', 'defi'],
    venues: ['pancakeswap'],
    turns: [
      'A token explorer over PancakeSwap\'s indexed chains: CAKE, BNB and a few majors on BNB Chain with price, 24h change and a daily chart, keyless through the explorer API.',
      'Let me switch chain (BNB Chain, Ethereum, Base) and see the same tokens priced there, flagging clearly when a token is not indexed on that chain instead of drawing nothing.',
      'Add a comparison mode: two tokens on one chart, both rebased to 100 at the start of the window, so relative performance is actually readable.',
      'Let me pick the window (1d, 7d, 30d, 90d) and remember chain, tokens and window.',
      'This API is undocumented and will change shape one day — be defensive: validate what comes back, show a plain message when a response is not what we expect, and never leave the tile blank.'
    ]
  },

  // -------------------------------------------------------------------------
  // ODDS — the two prediction venues Polymarket does not cover.
  // -------------------------------------------------------------------------
  {
    slug: 'kalshi-events',
    title: 'Event contracts',
    description: 'Kalshi event markets as probabilities, grouped by series, with each market\'s history. Keyless.',
    category: 'markets',
    tags: ['kalshi', 'prediction markets', 'probability', 'events'],
    venues: ['kalshi'],
    turns: [
      'A board of Kalshi\'s active event contracts: the question, the YES price as a probability in percent, today\'s move and the volume, grouped by series. Kalshi\'s public market data needs no account — `https://api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true&limit=200&status=open` returns the events with their markets nested, and prices are in cents so a price of 63 means 63%.',
      'Let me search, filter by category — economics, weather, politics, crypto — and sort by volume or by biggest move today.',
      'Clicking a market charts its probability over time from Kalshi\'s candlesticks, with the current level called out and the resolution date shown.',
      'Remember my filter, sort and open market; refresh a few times a minute and show when it last updated.',
      'Handle the edges: a market with no trades yet, one that has closed or settled, and an empty search should each read as a sentence rather than an empty box — and keep the probability bars readable when the widget is narrow.',
      'It never manages to paint: 200 events with their markets nested is a couple of thousand rows, and building them all in one pass means the widget cannot even produce a thumbnail — the capture gives up after 30 seconds. Show the top series and the top markets within each, cap what is rendered at once with a "show more" for the rest, and say how many markets matched in total so nothing looks hidden.'
    ]
  },
  {
    slug: 'predictit-politics',
    title: 'Political odds',
    description: 'PredictIt markets as a live probability board, with the field of each race stacked. Keyless.',
    category: 'news',
    tags: ['predictit', 'politics', 'odds', 'prediction markets'],
    venues: ['predictit'],
    turns: [
      'PredictIt\'s political markets as a board: each market with its contracts, the last trade price as a probability, and the change since yesterday\'s close. The public marketdata API is keyless and read-only.',
      'For a multi-contract market — a nomination race, say — show the whole field as stacked bars summing toward 100%, so the shape of the race is visible, and flag when the book sums well above 100.',
      'Let me search markets and pin the ones I care about to the top, remembering the pins.',
      'Add a movers list: the biggest probability changes since yesterday across every market, up and down.',
      'PredictIt has no history endpoint, so be honest about it — label everything as a snapshot with the time it was taken, poll gently, and if the API is unreachable keep the last snapshot with a stale badge instead of blanking.'
    ]
  },

  // -------------------------------------------------------------------------
  // SOCIAL — the keyless social venues, each read the way its community reads it.
  // -------------------------------------------------------------------------
  {
    slug: 'hackernews-reader',
    title: 'Hacker News reader',
    description: 'The HN front page with in-widget comment threads, a read marker and a saved reading list.',
    category: 'social',
    tags: ['hacker news', 'reader', 'comments', 'tech'],
    venues: ['hackernews'],
    turns: [
      'A Hacker News reader: the current front page with title, points, comment count, author, how long ago it was posted and the domain it links to. Keyless.',
      'Let me search stories by keyword and switch between the front page, the newest stories and my search, keeping the mode across reloads.',
      'Clicking a story opens its comment thread inside the widget — top-level comments with their replies collapsed and expandable — with a way back to the list.',
      'Mark stories I have already opened as read, dimmed and persisted, and let me save a story to a small reading list that survives reloads.',
      'Make it feel like a reader: j/k to move, enter to open, escape to go back, and honest empty and error states when a search finds nothing or the API is down.'
    ]
  },
  {
    slug: 'bluesky-feed',
    title: 'Bluesky pulse',
    description: 'Any Bluesky handle or search as a feed, with the engagement of each post charted over time.',
    category: 'social',
    tags: ['bluesky', 'feed', 'engagement', 'atproto'],
    venues: ['bluesky'],
    turns: [
      'A Bluesky reader: posts from a handle I choose, with author, text, time and the like/repost/reply counts, plus images where a post has them. The public AppView is keyless.',
      'Let me switch between a handle\'s posts and a keyword search, remembering which I was looking at and what I typed.',
      'Add an engagement view: the handle\'s recent posts plotted by likes over time, so I can see which ones landed — clicking a point jumps to that post in the list.',
      'Render images properly through the host image helper, keep the layout stable while they load, and let me open any post on bsky.app in a new tab.',
      'Handle a handle that does not exist, an empty feed and a rate limit each with their own message, and cap the feed length so scrolling stays fast.'
    ]
  },
  {
    slug: 'mastodon-trends',
    title: 'Fediverse trends',
    description: 'Trending posts, hashtags and links on any Mastodon instance, with a tag drill-down.',
    category: 'social',
    tags: ['mastodon', 'fediverse', 'trends', 'hashtags'],
    venues: ['mastodon'],
    turns: [
      'What is trending on Mastodon: the trending posts from mastodon.social with author, content, boosts and favourites. Use the trends endpoint — the public timeline needs authentication, trends does not.',
      'Add trending hashtags and trending links as two more views I can switch between, with each tag\'s recent usage as a small bar.',
      'Let me change the instance — mastodon.online, fosstodon.org, whatever I type — remember it, and always show which instance the data came from.',
      'Clicking a hashtag shows the trending posts carrying it, with a way back to the trends list.',
      'Strip the HTML content into readable text safely, collapse long posts behind a "more", and show a real message when an instance refuses unauthenticated reads rather than an empty list.'
    ]
  },
  {
    slug: 'lemmy-communities',
    title: 'Lemmy digest',
    description: 'Posts across Lemmy communities and instances, sortable, with thumbnails and inline bodies.',
    category: 'social',
    tags: ['lemmy', 'fediverse', 'communities', 'reader'],
    venues: ['lemmy'],
    turns: [
      'A Lemmy digest from lemmy.world: posts with title, community, author, score and comment count, sorted by hot. Keyless.',
      'Let me switch the sort (hot, active, new, top of the day, top of the week) and the community, remembering both, with a community search.',
      'Show the thumbnail and link domain where a post has one, and let me expand a post\'s body text in place rather than leaving the widget.',
      'Add an instance switcher (lemmy.ml, programming.dev, sh.itjust.works) and show which instance answered — in the fediverse the same community name exists in several places and that matters.',
      'Make it robust: an instance that is down, a community with no posts and a post with no body should all render something sensible, and the list should keep its scroll position when it refreshes.'
    ]
  },
  {
    slug: 'devto-digest',
    title: 'DEV digest',
    description: 'DEV Community articles by tag with a durable reading list and a tag breakdown of the feed.',
    category: 'social',
    tags: ['dev.to', 'articles', 'reading list', 'tags'],
    venues: ['devto'],
    turns: [
      'A DEV Community digest: the latest articles with title, author, tags, reading time and reactions. Keyless through the public Forem API.',
      'Let me filter by tag — javascript, python, rust, ai, whatever I type — and switch between latest and top of the week, remembering both.',
      'Add a reading list I can add articles to, stored durably so it survives everything, with a read/unread toggle.',
      'Show the cover image where an article has one, in a card layout that stays tidy when images are missing, and give me a compact/comfortable density toggle.',
      'Add a small chart of the tags present in the current feed so I can see what the community is writing about right now, and make every failure state say something specific.'
    ]
  },

  // -------------------------------------------------------------------------
  // PLACES — the geo venues. All three are map-first and keyless.
  // -------------------------------------------------------------------------
  {
    slug: 'opensky-flights',
    title: 'Flights overhead',
    description: 'Every aircraft in the air over an area, live on a map, followable, with an altitude profile.',
    category: 'monitoring',
    tags: ['flights', 'opensky', 'map', 'aviation'],
    venues: ['opensky', 'nominatim'],
    turns: [
      'Live aircraft over an area: a map with every plane currently in the air inside the visible box, each drawn as an arrow rotated to its heading, from OpenSky\'s keyless state vectors.',
      'Let me search a place to move the map — geocode the name — and refetch as I pan and zoom, with a debounce and a bounding box so the requests stay sane.',
      'Clicking a plane shows its callsign, origin country, altitude, ground speed, vertical rate and how stale the position is — and lets me follow it, with the map keeping it centred as it updates.',
      'Add a list of the aircraft in view beside the map, sorted by altitude, and a small histogram of altitudes so the traffic layers are visible at a glance.',
      'OpenSky rate-limits anonymous callers hard: poll gently, back off visibly on a 429 rather than hammering, and keep the last positions on the map with a stale badge instead of clearing it.'
    ]
  },
  {
    slug: 'overpass-nearby',
    title: 'What\'s around here',
    description: 'Every café, pharmacy, ATM or hospital within a radius, from OpenStreetMap, mapped and listed.',
    category: 'utilities',
    tags: ['openstreetmap', 'overpass', 'places', 'map'],
    venues: ['overpass', 'nominatim'],
    turns: [
      'Show me what is around a place: I type a place name, and every café, pharmacy, ATM and hospital within a radius appears on a map, straight from OpenStreetMap through Overpass. Both keyless.',
      'Let me toggle which categories are shown, set the radius, and see the count per category update as I change them.',
      'Add a list beside the map sorted by distance from the centre with the distance in metres — clicking a row highlights its marker, clicking a marker highlights the row.',
      'Remember my place, radius and categories, and open on a busy city centre by default so the widget is never empty on first load.',
      'Overpass can be slow or refuse an oversized query: show a real progress state, say plainly when the area is too big and the radius should come down, and never leave a spinner running forever.'
    ]
  },
  {
    slug: 'nominatim-places',
    title: 'Place pins',
    description: 'Search or click any place on Earth, pin it with a note, and measure between your pins. Keyless.',
    category: 'utilities',
    tags: ['geocoding', 'nominatim', 'pins', 'map'],
    venues: ['nominatim'],
    turns: [
      'A place notebook: search any place or address with OpenStreetMap\'s keyless geocoder, see the matches with their type and full address, and put the chosen one on a map.',
      'Let me pin places to a saved list that survives reloads, each with a note I can edit, and show every pin on the map at once.',
      'Clicking anywhere on the map should reverse-geocode that point and offer to pin it, so I can collect places whose name I do not know.',
      'Add distances: with a pin selected, show how far each other pin is from it, sorted, and draw the line between them on the map.',
      'Be a good OSM citizen — debounce the search, cache repeated lookups, and show a clear message on no results or a rate limit. A failed lookup must never lose a pin.',
      'On a fresh install it opens on a world map with an empty panel saying "search for a place", which teaches nobody anything. Start it with three or four example pins already dropped on well-known places, zoomed to fit them, each visibly marked as an example and clearable in one action — so a new user sees the pins, the notes and the distance measuring working before typing a word. Once they add their own pin the examples stop coming back.'
    ]
  },
  {
    slug: 'nager-holidays',
    title: 'Holiday planner',
    description: 'Public holidays for any two countries side by side, with long weekends and best-bridge suggestions.',
    category: 'productivity',
    tags: ['holidays', 'calendar', 'planning', 'countries'],
    venues: ['nager_date'],
    turns: [
      'Public holidays for a country I choose, for this year: a year view with the holidays marked and a list with dates, names and whether each is nationwide. Nager.Date is keyless.',
      'Put the next holiday as a countdown at the top, and highlight long weekends — where a holiday falls next to a weekend.',
      'Let me compare two countries side by side, because half the point is knowing when the other office is shut.',
      'Let me change the year, remember both countries and the year, and say so plainly when a country code has no data rather than showing an empty year.',
      'Add a bridge planner: for a number of vacation days I pick, suggest the days off that produce the longest continuous breaks, and keep the year view readable when the tile is small.'
    ]
  },

  // -------------------------------------------------------------------------
  // EXPLORE — the general-purpose knowledge venues, where the widget is the
  // query interface rather than a fixed report.
  // -------------------------------------------------------------------------
  {
    slug: 'wikidata-explorer',
    title: 'Ask Wikidata',
    description: 'Run real SPARQL against Wikidata and get a map, a chart or a table depending on what comes back.',
    category: 'data',
    tags: ['wikidata', 'sparql', 'map', 'query'],
    venues: ['wikidata'],
    turns: [
      'A Wikidata explorer: pick a question from a short menu — every active volcano, every nuclear reactor, the tallest buildings, every UNESCO site — run the SPARQL and put the results on a map with a table beside it. Keyless.',
      'Let me see and edit the SPARQL behind the selected question and re-run it, so the widget doubles as a way to learn the query language.',
      'Handle the result shape properly: rows with coordinates get mapped, rows with a label and a number get charted, anything else becomes a table — and say which mode it chose and why.',
      'Show the entity image where there is one, in a hover card, and link each row through to its Wikidata item and its Wikipedia article.',
      'SPARQL times out on a careless query: surface the endpoint\'s actual error text, keep the previous result on screen, and remember my last question along with any edits I made to it.',
      'It opens on "Query returned 0 rows". The volcano query filters on a property that matches nothing — I checked at the endpoint: with `wdt:P685` (an NCBI taxonomy id) it returns 0, with `wdt:P1246` also 0, and with the Global Volcanism Program id `wdt:P1886` it returns 1282. You can POST a query with probe_url now (method POST, contentType application/sparql-query), so RUN EVERY PRESET before you finish, wrap each in SELECT (COUNT(*) AS ?n), and tell me the count you got for each one. Any filter that contributes zero comes out. A menu of questions that return nothing is worse than one question that works.',
      'Volcanoes work now (1462 rows), but the Nuclear Reactors preset is still empty: `wd:Q1378350` matches nothing with coordinates. `wd:Q134447` (nuclear power plant) returns 385 — use that. This is the third time a preset has shipped matching zero items, so make the check part of finishing: POST every preset with probe_url, and if any of them comes back with no rows, fix it before you reply. Tell me the row count for each preset in your answer.',
      'Opening it is a blank frame for six or seven seconds while the query runs, and every so often the endpoint just answers 502 and there is nothing at all — I timed the default question at 6.2s for 1500 rows, with one outright 502 in three tries. Cache the last successful result per question and paint it the moment the widget opens, labelled as cached with the time it was taken, while the fresh query runs behind it. If the refresh fails, keep the cached rows on screen and say the refresh failed rather than replacing them with an error.',
      'Last thing, and it is about the code rather than the screen: the question list exists three times over — QUESTIONS, UNIQUE_QUESTIONS built by a dedupe loop, then QUESTIONS_FINAL — with a patch line reassigning UNIQUE_QUESTIONS[0] to work around a duplicate volcano entry. These examples get read and forked, so that is worth cleaning up: ONE list of questions, each appearing once, with the query that actually returns rows. Nothing about the behaviour should change.'
    ]
  },
  {
    slug: 'gdelt-news-map',
    title: 'World news map',
    description: 'Any topic\'s global coverage from GDELT, mapped by source country and timelined with tone. Keyless.',
    category: 'news',
    tags: ['gdelt', 'news', 'map', 'timeline'],
    venues: ['gdelt'],
    turns: [
      'A world news map from GDELT: I search a topic, and the matching articles of the last few days appear on a map by where they were reported, with a list beside it showing source, headline and time. Keyless.',
      'Add a volume timeline under the map — articles per day mentioning the topic over the window — and let me brush a range on it to filter both the map and the list.',
      'Colour the points by tone, which GDELT scores, with a legend, so I can see where the coverage is negative and where it is positive.',
      'Let me change the window (24h, 3d, 7d, 30d) and the language, remembering the topic, window and language.',
      'GDELT returns nothing for plenty of queries and sometimes answers with an HTML error page instead of JSON — handle both explicitly, and cluster the points when there are hundreds so the map stays readable.',
      'It opens on an empty map saying "Enter a topic above and press Search", which is the worst thing a widget can do on someone\'s first day — the whole point is that there is something alive on screen before they touch anything. Open on a sensible default topic straight away (something always in the news, and say which topic it picked), and remember the last topic I searched so it comes back to mine after that.',
      'Now it opens on the default topic but shows "0 articles", which is not what happened — GDELT rate-limits hard (I hit 429 after a handful of requests in a row) and the widget reports the empty result as if the topic had no coverage. A 429, and the HTML error page GDELT sometimes serves instead of JSON, each need their own state: say it is rate-limited, retry after a wait, and keep whatever was already on screen. Space the article-list and timeline-volume calls rather than firing them together, since that doubles the rate immediately. The query syntax itself is right — `climate change sourcelang:English` returns articles.'
    ]
  },
  {
    slug: 'api-playground',
    title: 'API playground',
    description: 'Six keyless public APIs in one board, each showing its endpoint and the raw JSON behind it.',
    category: 'fun',
    tags: ['public apis', 'playground', 'json', 'learning'],
    venues: ['public_apis'],
    turns: [
      'A playground of keyless public APIs, one tile each: a random dog photo, today\'s XKCD, a random fact, where the ISS is right now, something to do when bored, and a random quote. Each tile refreshes on its own button. Pick APIs you can verify actually answer right now.',
      'Show the endpoint behind each tile in small type, with a "raw response" toggle that reveals the JSON that produced what I am looking at — half the point is teaching what these APIs are.',
      'Add a "surprise me" button that refreshes everything at once with a slight stagger, and let me hide tiles I do not care about, remembering which.',
      'Put the ISS on a small map with its ground track over the last few minutes, because a latitude and longitude on their own are just numbers.',
      'These are community APIs and some are down on any given day: each tile has to fail on its own with its own retry, never taking the others with it, and the layout must not jump when one is missing.',
      'One content problem: the advice/fact tiles are pulling from APIs that serve adult-flavoured one-liners — the first load gave me a joke about going commando to a meeting. This is the first thing a brand-new user sees in the app, so every tile has to be reliably family-safe. Replace those sources with ones whose whole corpus is safe (an activity suggestion, a cat fact, a number/date fact, a public-domain quote), verify each one actually answers, and keep the tile count and layout as they are.',
      'You kept uselessfacts and adviceslip — those are exactly the two I asked you to drop, and adviceslip is where the "going commando to a meeting" line came from. Replace them for real. I checked these and they answer right now: `https://catfact.ninja/fact` -> {fact}, `https://bored-api.appbrewery.com/random` -> {activity, type, participants}, `https://opentdb.com/api.php?amount=1&category=9&difficulty=easy&type=multiple` -> a general-knowledge question with answers (note the fields are HTML-escaped), and `https://api.dictionaryapi.dev/api/v2/entries/en/<word>` -> a word with its phonetics and meanings. Use whichever three fit the tiles, keep the endpoint line and Raw toggle on each, and do not leave either of the old two in the file.'
    ]
  },
  {
    slug: 'space-weather',
    title: 'Space weather',
    description: 'NOAA space weather live: planetary Kp, solar wind speed and Bz, and a plain-English aurora verdict.',
    category: 'space',
    tags: ['space', 'aurora', 'noaa'],
    venues: [],
    turns: [
      'A space-weather dashboard from the free NOAA SWPC JSON feeds (services.swpc.noaa.gov/products): the planetary Kp index as a gauge, plus solar wind speed and the Bz component as two sparklines over the last day.',
      'Add a one-line verdict in plain English: how likely is an aurora tonight, and how far south. Colour it by Kp. If any feed fails, show which one and keep the others.',
      'Let me click the Kp gauge to pin a threshold I care about, remember it, and emit a widget-bus event with the current Kp so a neighbouring widget can react.'
    ]
  },
  {
    slug: 'launch-board',
    title: 'Launch board',
    description: 'The next rocket launches as live countdown tiles, filterable by agency, from Launch Library 2.',
    category: 'space',
    tags: ['space', 'launches', 'countdown'],
    venues: [],
    turns: [
      'The next upcoming rocket launches from the free Launch Library 2 API (ll.thespacedevs.com/2.2.0/launch/upcoming) as tiles, each with a live ticking countdown, rocket, pad and mission name.',
      'Add agency filter chips built from the data, and let me pin a launch so it stays at the top and the choice persists. It is rate limited, so cache the response and say when it was fetched.',
      'If the API returns a rate-limit error, show the cached launches with a clear stale badge rather than an empty tile.'
    ]
  },
  {
    slug: 'people-in-space',
    title: 'People in space',
    description: 'Where the ISS is right now and a ground track of its next orbit.',
    category: 'space',
    tags: ['space', 'iss', 'orbit'],
    venues: [],
    turns: [
      'Show the ISS right now on the built-in map using a keyless HTTPS position source, with its ground track for the next 90 minutes and the current altitude and speed. Open Notify is HTTP-only and will be blocked as mixed content, so use an HTTPS source.',
      'Add a "who is overhead" readout: the distance from a place I pick on the map to the station, and whether it is visible tonight. Persist the place.',
      'Handle the feed being down with a real message and the last known position.'
    ]
  },
  {
    slug: 'near-earth-objects',
    title: 'Near-earth objects',
    description: 'This week’s asteroid flybys as a radial chart of distance measured in Moons.',
    category: 'space',
    tags: ['space', 'asteroids', 'nasa'],
    venues: [],
    turns: [
      'NASA NeoWs asteroid feed (api.nasa.gov/neo/rest/v1/feed) using api_key=DEMO_KEY: this week’s close approaches as a radial chart, distance from Earth in lunar distances, dot size by estimated diameter, hazardous ones in red.',
      'Click an asteroid for its speed, size and approach time. Add a toggle to sort by distance or by size and remember it. DEMO_KEY is rate limited, so cache and show a friendly message on a 429.',
      'The smoke run flagged an unhandled promise rejection ("Unavailable"). ctx.glance.set returns a promise that can reject, for example when the user is signed out, and a try/catch around it does not catch that. Make sure the rejection is caught so it can never surface, and keep everything else as it is.'
    ]
  },
  {
    slug: 'eonet-events',
    title: 'Natural events',
    description: 'Open wildfires, storms, volcanoes and icebergs on a live world map from NASA EONET.',
    category: 'planet',
    tags: ['nature', 'map', 'nasa'],
    venues: [],
    turns: [
      'Every open natural event from NASA EONET (eonet.gsfc.nasa.gov/api/v3/events?status=open) on the built-in map: wildfires, severe storms, volcanoes, sea ice, each category its own colour and icon.',
      'Category filter chips with counts, a click opens the event with its sources and dates, and a list beside the map that flies to the event. The API can be slow, so show a loading state and a retry.'
    ]
  },
  {
    slug: 'grid-mix',
    title: 'Grid mix',
    description: 'How green the power grid is right now and the greenest hour to run something heavy.',
    category: 'planet',
    tags: ['energy', 'carbon', 'grid'],
    venues: [],
    turns: [
      'The UK grid from the keyless Carbon Intensity API (api.carbonintensity.org.uk): current intensity, the generation mix as a stacked bar, and the next 48 hours forecast as a line.',
      'Add a "greenest hour to run the dishwasher" bar that highlights the lowest forecast window. Then add Germany’s mix from api.energy-charts.info/public_power as a second tab, and let me compare the two. Persist the tab.'
    ]
  },
  {
    slug: 'river-gauges',
    title: 'River gauges',
    description: 'Live river levels from USGS gauges near a pin, against flood stage.',
    category: 'planet',
    tags: ['water', 'usgs', 'map'],
    venues: [],
    turns: [
      'Live river gauge height from the USGS water services (waterservices.usgs.gov/nwis/iv) for gauges near a point I drop on the map, each with a 3-day sparkline.',
      'Let me brush a time range on one sparkline and have the others zoom to match. Persist my pin. If a gauge returns no data show "no recent reading", not a blank.'
    ]
  },
  {
    slug: 'marine-swell',
    title: 'Marine swell',
    description: 'Wave height, period and direction as a compass, with a surf or sail go/no-go score.',
    category: 'planet',
    tags: ['ocean', 'waves', 'weather'],
    venues: [],
    turns: [
      'Open-Meteo Marine API (marine-api.open-meteo.com): current wave height, period and direction for a coast I pick, drawn as a compass with the swell arrow, plus a 5-day hourly wave chart.',
      'Add a go/no-go score for surfing and for sailing with the reasoning shown, and let me save several coasts and flip between them.'
    ]
  },
  {
    slug: 'wiki-live-edits',
    title: 'Wikipedia live edits',
    description: 'The live firehose of Wikipedia edits as a bubble field, by language.',
    category: 'curiosity',
    tags: ['wikipedia', 'stream', 'live'],
    venues: [],
    turns: [
      'Connect to the Wikimedia EventStreams recentchange stream (stream.wikimedia.org/v2/stream/recentchange) and show the live edits as bubbles that drift up and fade, coloured by language wiki, sized by byte change. Cap the on-screen count so it never janks.',
      'Click a bubble to open its article title and editor, and add a per-minute edits counter and a pause button. Reconnect with backoff if the stream drops and say so.'
    ]
  },
  {
    slug: 'inat-sightings',
    title: 'Nature sightings',
    description: 'The latest research-grade wildlife sightings near you from iNaturalist, with photos.',
    category: 'curiosity',
    tags: ['nature', 'iNaturalist', 'map'],
    venues: [],
    turns: [
      'Latest research-grade observations from the iNaturalist API (api.inaturalist.org/v1/observations) near a point I pick on the built-in map, each as a photo pin with the species name.',
      'Filter by iconic taxon (birds, plants, insects...) with chips, click a pin for the photo and common name, and remember my place and filter.'
    ]
  },
  {
    slug: 'citybikes-live',
    title: 'Bike stations',
    description: 'Nearest bike-share stations with live bikes and free docks, from CityBikes.',
    category: 'curiosity',
    tags: ['transport', 'bikes', 'live'],
    venues: [],
    turns: [
      'The CityBikes API (api.citybik.es/v2/networks) : find the network in a city I choose, and show the nearest stations on the map with bikes available and free docks as little bars.',
      'Let me pin favourite stations to a list at the top, persist them, and refresh every minute with a visible last-updated time. Handle a network being offline.'
    ]
  },
  {
    slug: 'art-roulette',
    title: 'Art roulette',
    description: 'A random artwork from two open museum collections, with a gallery you build.',
    category: 'curiosity',
    tags: ['art', 'museum', 'random'],
    venues: [],
    turns: [
      'A random public-domain artwork with an image from the Met Museum open API (collectionapi.metmuseum.org) or the Art Institute of Chicago API (api.artic.edu/api/v1/artworks), with title, artist, year and the museum.',
      'Add a "more like this" button (same department or style), and a save-to-gallery heart that stores a grid of saved works with ctx.store. Some Met objects have no image, so skip them silently.'
    ]
  }
]
