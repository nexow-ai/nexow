// Ready-to-run bot templates for the Build experience. Each one produces a full
// BotBuilder that already passes validateSpec — so a user can deploy a working
// bot in two taps, with or without a connected broker/database. Templates that
// need a connection are always LISTED (so people discover what's possible) but
// stay locked until a matching cloud connection exists.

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

export interface BotStarter {
  id: string
  icon: string
  /** i18n key under bots.starters.<id>.title */
  titleKey: string
  /** i18n key under bots.starters.<id>.body */
  bodyKey: string
  requires: StarterRequirement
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
  // ── instant: keyless public data, zero setup ─────────────────────────────────
  {
    id: 'btcDrop',
    icon: 'i-lucide-trending-down',
    titleKey: 'bots.starters.btcDrop.title',
    bodyKey: 'bots.starters.btcDrop.body',
    requires: 'none',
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
    id: 'ethLevel',
    icon: 'i-lucide-gauge',
    titleKey: 'bots.starters.ethLevel.title',
    bodyKey: 'bots.starters.ethLevel.body',
    requires: 'none',
    build: () => base({
      title: 'ETH above 4000',
      processor: 'threshold',
      source: { provider: 'binance', symbol: 'ETHUSDT', interval: '15m' },
      params: { field: 'close', op: 'gt', value: 4000 },
      topic: 'eth-level',
      schedule: '15m'
    })
  },
  {
    id: 'btc100k',
    icon: 'i-lucide-party-popper',
    titleKey: 'bots.starters.btc100k.title',
    bodyKey: 'bots.starters.btc100k.body',
    requires: 'none',
    build: () => base({
      title: 'BTC breaks 100k',
      processor: 'threshold',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
      params: { field: 'close', op: 'gt', value: 100000 },
      topic: 'btc-100k',
      schedule: '1h'
    })
  },
  {
    id: 'solPump',
    icon: 'i-lucide-rocket',
    titleKey: 'bots.starters.solPump.title',
    bodyKey: 'bots.starters.solPump.body',
    requires: 'none',
    build: () => base({
      title: 'SOL pump alert',
      processor: 'change',
      source: { provider: 'binance', symbol: 'SOLUSDT', interval: '5m' },
      params: { lookback: 24, pct: 8, direction: 'up' },
      topic: 'sol-pump',
      schedule: '15m'
    })
  },
  {
    id: 'maCross',
    icon: 'i-lucide-git-fork',
    titleKey: 'bots.starters.maCross.title',
    bodyKey: 'bots.starters.maCross.body',
    requires: 'none',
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
    id: 'rsiOversold',
    icon: 'i-lucide-activity',
    titleKey: 'bots.starters.rsiOversold.title',
    bodyKey: 'bots.starters.rsiOversold.body',
    requires: 'none',
    build: () => base({
      title: 'BTC RSI oversold',
      processor: 'rsi',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
      params: { period: 14, level: 30, direction: 'below' },
      topic: 'btc-rsi',
      schedule: '1h'
    })
  },
  {
    id: 'volSpike',
    icon: 'i-lucide-bar-chart-3',
    titleKey: 'bots.starters.volSpike.title',
    bodyKey: 'bots.starters.volSpike.body',
    requires: 'none',
    build: () => base({
      title: 'SOL volume spike',
      processor: 'volume-spike',
      source: { provider: 'binance', symbol: 'SOLUSDT', interval: '15m' },
      params: { lookback: 24, factor: 3 },
      topic: 'sol-volume',
      schedule: '15m'
    })
  },
  {
    id: 'btcDigest',
    icon: 'i-lucide-newspaper',
    titleKey: 'bots.starters.btcDigest.title',
    bodyKey: 'bots.starters.btcDigest.body',
    requires: 'none',
    build: () => base({
      title: 'BTC digest',
      processor: 'digest',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '15m', limit: 24 },
      params: {},
      topic: 'btc-digest',
      schedule: '15m',
      delivery: ['bus', 'notify']
    })
  },
  {
    id: 'dailyClose',
    icon: 'i-lucide-sunset',
    titleKey: 'bots.starters.dailyClose.title',
    bodyKey: 'bots.starters.dailyClose.body',
    requires: 'none',
    build: () => base({
      title: 'BTC daily close report',
      processor: 'digest',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1d', limit: 30 },
      params: {},
      topic: 'btc-daily',
      schedule: '1d',
      delivery: ['notify', 'bus']
    })
  },
  // ── with your connections: cloud broker / database ──────────────────────────
  {
    id: 'newTrade',
    icon: 'i-lucide-briefcase',
    titleKey: 'bots.starters.newTrade.title',
    bodyKey: 'bots.starters.newTrade.body',
    requires: 'account',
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
    build: ({ connection } = {}) => base({
      title: 'BTC archive to my database',
      processor: 'digest',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h', limit: 24 },
      params: {},
      topic: 'btc-archive',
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
