// Ready-to-run bot templates for the Build experience. Each one produces a full
// BotBuilder that already passes validateSpec — so a user can deploy a working
// bot in two taps, with or without a connected broker/database. Templates that
// need a connection are always LISTED (so people discover what's possible) but
// stay locked until a matching cloud connection exists.
//
// ── WHY THESE ARE NOT ALL CRYPTO ──
// They used to be. Every template watched BTC, ETH or SOL, which taught people that a
// bot is a crypto alert — and the ceiling on that was not a design choice, it was that
// exchanges were the only venues serving `Candle[]`. Four keyless public sources now do
// too (ECB FX fixings, Open-Meteo weather, USGS earthquakes, Wikipedia pageviews — see
// ~/connections/providers/lib/openSeries), so the same processors reach FX, weather,
// seismic activity and public attention with no key and no setup.
//
// The catalog is ordered and grouped to make that obvious the moment the gallery opens:
// somebody scrolling it should come away knowing a bot can watch a frost, a fault line
// or a news cycle, not just a coin.

import { defaultDeliveriesFor, type Delivery } from '~/bots/contract'
import { isCloudAccountProvider } from '~/bots/accountProviders'
import { isCloudDbProvider } from '~/bots/dbProviders'
import type { BotBuilder } from '~/bots/builder'

export interface StarterConnection {
  id: string
  providerId: string
  accountId?: string | null
}

/** What a template needs before it can run: nothing, a cloud broker, or a cloud
 *  database. Drives the gallery badges and the locked state. */
export type StarterRequirement = 'none' | 'account' | 'db'

/** What a template WATCHES. Purely a display grouping — a flat list of twelve is a wall,
 *  and the whole point of the catalog is that someone discovers the non-obvious ones. */
export type StarterDomain = 'markets' | 'weather' | 'planet' | 'attention' | 'connected'

/** Domains in gallery order. Markets first because it is what people arrive expecting;
 *  everything after it is the surprise. */
export const STARTER_DOMAINS: readonly StarterDomain[] = ['markets', 'weather', 'planet', 'attention', 'connected']

export interface BotStarter {
  id: string
  icon: string
  /** i18n key under bots.starters.<id>.title */
  titleKey: string
  /** i18n key under bots.starters.<id>.body */
  bodyKey: string
  requires: StarterRequirement
  domain: StarterDomain
  build: (opts?: { connection?: StarterConnection | null }) => BotBuilder
}

function base(partial: Omit<BotBuilder, 'id' | 'delivery' | 'dbSink' | 'webhookSink'> & { delivery?: Delivery[]; dbSink?: BotBuilder['dbSink'] }): BotBuilder {
  const { delivery, dbSink, ...rest } = partial
  return {
    id: null,
    ...rest,
    delivery: delivery ?? defaultDeliveriesFor(rest.processor),
    dbSink: dbSink ?? null,
    // No template pre-wires a webhook — the URL is only the user's to name.
    webhookSink: null
  }
}

/** Template catalog — order is the UI order within each group (most common first). */
export const BOT_STARTERS: readonly BotStarter[] = [
  // ── markets: crypto + FX, all keyless ────────────────────────────────────────
  {
    id: 'btcDrop',
    icon: 'i-lucide-trending-down',
    titleKey: 'bots.starters.btcDrop.title',
    bodyKey: 'bots.starters.btcDrop.body',
    requires: 'none',
    domain: 'markets',
    build: () => base({
      title: 'BTC 5% drop',
      processor: 'change',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '5m' },
      params: { lookback: 12, pct: 5, direction: 'down' },
      topic: 'btc-drop',
      schedule: '5m'
    })
  },
  {
    id: 'maCross',
    icon: 'i-lucide-git-fork',
    titleKey: 'bots.starters.maCross.title',
    bodyKey: 'bots.starters.maCross.body',
    requires: 'none',
    domain: 'markets',
    build: () => base({
      title: 'BTC MA crossover',
      processor: 'crossover',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
      params: { fast: 9, slow: 21 },
      topic: 'btc-cross',
      schedule: '1h'
    })
  },
  {
    id: 'euroSwing',
    icon: 'i-lucide-euro',
    titleKey: 'bots.starters.euroSwing.title',
    bodyKey: 'bots.starters.euroSwing.body',
    requires: 'none',
    domain: 'markets',
    // The ECB publishes ONE fixing per business day (~16:00 CET), so the series is daily
    // and the heartbeat is 4h — often enough to catch the new fixing the day it lands,
    // without asking a once-a-day source a question every five minutes.
    build: () => base({
      title: 'EUR/USD weekly swing',
      processor: 'change',
      source: { provider: 'frankfurter', symbol: 'EURUSD', interval: '1d', limit: 30 },
      params: { lookback: 5, pct: 1.5, direction: 'both' },
      topic: 'eurusd-swing',
      schedule: '4h'
    })
  },
  {
    id: 'yenWatch',
    icon: 'i-lucide-japanese-yen',
    titleKey: 'bots.starters.yenWatch.title',
    bodyKey: 'bots.starters.yenWatch.body',
    requires: 'none',
    domain: 'markets',
    build: () => base({
      title: 'USD/JPY above 160',
      processor: 'threshold',
      source: { provider: 'frankfurter', symbol: 'USDJPY', interval: '1d', limit: 20 },
      params: { field: 'close', op: 'gt', value: 160 },
      topic: 'usdjpy-level',
      schedule: '4h'
    })
  },
  {
    id: 'sterlingTrend',
    icon: 'i-lucide-pound-sterling',
    titleKey: 'bots.starters.sterlingTrend.title',
    bodyKey: 'bots.starters.sterlingTrend.body',
    requires: 'none',
    domain: 'markets',
    build: () => base({
      title: 'GBP/USD trend turn',
      processor: 'crossover',
      source: { provider: 'frankfurter', symbol: 'GBPUSD', interval: '1d', limit: 90 },
      params: { fast: 20, slow: 50 },
      topic: 'gbpusd-trend',
      schedule: '4h'
    })
  },
  // ── weather: keyless, coordinates carried in the symbol ──────────────────────
  {
    id: 'frostAlert',
    icon: 'i-lucide-snowflake',
    titleKey: 'bots.starters.frostAlert.title',
    bodyKey: 'bots.starters.frostAlert.body',
    requires: 'none',
    domain: 'weather',
    build: () => base({
      title: 'Frost warning · Madrid',
      processor: 'threshold',
      source: { provider: 'open_meteo', symbol: '40.42,-3.70', interval: '1h', limit: 48 },
      params: { field: 'close', op: 'lt', value: 0 },
      topic: 'frost',
      schedule: '1h'
    })
  },
  {
    id: 'heatwave',
    icon: 'i-lucide-sun',
    titleKey: 'bots.starters.heatwave.title',
    bodyKey: 'bots.starters.heatwave.body',
    requires: 'none',
    domain: 'weather',
    // `high` on a DAILY candle is the day's real peak temperature (bucketCandles rolls the
    // hourly observations), which is exactly what "did it get above 35 today" means.
    build: () => base({
      title: 'Heatwave watch · Seville',
      processor: 'threshold',
      source: { provider: 'open_meteo', symbol: '37.39,-5.99', interval: '1d', limit: 14 },
      params: { field: 'high', op: 'gt', value: 35 },
      topic: 'heatwave',
      schedule: '1h'
    })
  },
  {
    id: 'rainToday',
    icon: 'i-lucide-cloud-rain',
    titleKey: 'bots.starters.rainToday.title',
    bodyKey: 'bots.starters.rainToday.body',
    requires: 'none',
    domain: 'weather',
    build: () => base({
      title: 'Heavy rain · London',
      processor: 'threshold',
      source: { provider: 'open_meteo', symbol: '51.51,-0.13:precipitation', interval: '1d', limit: 14 },
      params: { field: 'high', op: 'gt', value: 5 },
      topic: 'rain',
      schedule: '1h'
    })
  },
  // ── planet: event feeds, where volume means "how many happened" ──────────────
  {
    id: 'bigQuake',
    icon: 'i-lucide-waves',
    titleKey: 'bots.starters.bigQuake.title',
    bodyKey: 'bots.starters.bigQuake.body',
    requires: 'none',
    domain: 'planet',
    // `high` is the largest magnitude in the hour — so this fires on the quake itself,
    // not on an average that a single large event would barely move.
    build: () => base({
      title: 'Major earthquake (M6+)',
      processor: 'threshold',
      source: { provider: 'usgs_earthquake', symbol: 'M5.5', interval: '1h', limit: 72 },
      params: { field: 'high', op: 'gte', value: 6 },
      topic: 'big-quake',
      schedule: '15m'
    })
  },
  {
    id: 'quakeSwarm',
    icon: 'i-lucide-activity',
    titleKey: 'bots.starters.quakeSwarm.title',
    bodyKey: 'bots.starters.quakeSwarm.body',
    requires: 'none',
    domain: 'planet',
    // volume = the NUMBER of quakes in the bucket, so volume-spike reads as "far more
    // tremors than usual around here" — the classic swarm signature.
    build: () => base({
      title: 'Quake swarm · Southern California',
      processor: 'volume-spike',
      source: { provider: 'usgs_earthquake', symbol: 'M2.5@34.05,-118.24,300', interval: '1h', limit: 168 },
      params: { lookback: 48, factor: 3 },
      topic: 'quake-swarm',
      schedule: '1h'
    })
  },
  // ── attention: what the world is reading ────────────────────────────────────
  {
    id: 'trendingArticle',
    icon: 'i-lucide-flame',
    titleKey: 'bots.starters.trendingArticle.title',
    bodyKey: 'bots.starters.trendingArticle.body',
    requires: 'none',
    domain: 'attention',
    build: () => base({
      title: 'Attention spike · Artificial intelligence',
      processor: 'change',
      source: { provider: 'wikipedia', symbol: 'Artificial_intelligence', interval: '1d', limit: 45 },
      params: { lookback: 7, pct: 60, direction: 'up' },
      topic: 'attention-spike',
      schedule: '4h'
    })
  },
  {
    id: 'attentionIndex',
    icon: 'i-lucide-line-chart',
    titleKey: 'bots.starters.attentionIndex.title',
    bodyKey: 'bots.starters.attentionIndex.body',
    requires: 'none',
    domain: 'attention',
    // A digest rather than a condition: this one exists to FEED widgets a steady series,
    // which is the half of bots people discover last.
    build: () => base({
      title: 'Public attention index',
      processor: 'digest',
      source: { provider: 'wikipedia', symbol: 'Climate_change', interval: '1d', limit: 60 },
      params: {},
      topic: 'attention-index',
      schedule: '4h',
      delivery: ['bus', 'notify']
    })
  },
  // ── with your connections: cloud broker / database ──────────────────────────
  {
    id: 'newTrade',
    icon: 'i-lucide-briefcase',
    titleKey: 'bots.starters.newTrade.title',
    bodyKey: 'bots.starters.newTrade.body',
    requires: 'account',
    domain: 'connected',
    build: ({ connection } = {}) => base({
      title: 'New trade alert',
      processor: 'new-trade',
      source: {
        provider: connection?.providerId || 'oanda',
        connectionId: connection?.id || '',
        ...(connection?.accountId ? { account: connection.accountId } : {})
      },
      params: {},
      topic: 'new-trade',
      schedule: '5m'
    })
  },
  {
    id: 'dbLogger',
    icon: 'i-lucide-database-backup',
    titleKey: 'bots.starters.dbLogger.title',
    bodyKey: 'bots.starters.dbLogger.body',
    requires: 'db',
    domain: 'connected',
    build: ({ connection } = {}) => base({
      title: 'Weather archive to my database',
      processor: 'digest',
      source: { provider: 'open_meteo', symbol: '40.42,-3.70', interval: '1h', limit: 24 },
      params: {},
      topic: 'weather-archive',
      schedule: '1h',
      delivery: ['bus', 'db'],
      dbSink: connection ? { connectionId: connection.id, table: 'bot_signals' } : null
    })
  }
]

/** Whether a connection satisfies a template's requirement. */
function matches(requires: StarterRequirement, c: StarterConnection): boolean {
  if (requires === 'account') return isCloudAccountProvider(c.providerId)
  if (requires === 'db') return isCloudDbProvider(c.providerId)
  return false
}

/** Pick the cloud connection a template should attach (first match, or null). */
export function starterConnectionFor(
  starter: BotStarter,
  connections: StarterConnection[]
): StarterConnection | null {
  if (starter.requires === 'none') return null
  return connections.find((c) => matches(starter.requires, c)) ?? null
}

/** Whether the user can run a template right now. Templates that need a broker or
 *  database stay visible-but-locked until a matching cloud connection exists. */
export function starterUnlocked(starter: BotStarter, connections: StarterConnection[]): boolean {
  return starter.requires === 'none' || starterConnectionFor(starter, connections) !== null
}

/** The catalog split for display: instant templates vs connection-powered ones. */
export function starterGroups(): { instant: BotStarter[]; connected: BotStarter[] } {
  return {
    instant: BOT_STARTERS.filter((s) => s.requires === 'none'),
    connected: BOT_STARTERS.filter((s) => s.requires !== 'none')
  }
}

/** The catalog by domain, in gallery order, skipping any domain with no templates.
 *  Empty domains are dropped rather than rendered as a bare heading. */
export function starterDomains(): { domain: StarterDomain; starters: BotStarter[] }[] {
  return STARTER_DOMAINS
    .map((domain) => ({ domain, starters: BOT_STARTERS.filter((s) => s.domain === domain) }))
    .filter((g) => g.starters.length > 0)
}
