/**
 * WHAT THE TEN EXAMPLES ARE ASKED FOR.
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
  }
]
