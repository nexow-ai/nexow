// Ready-to-run bot recipes for the empty Build experience. Each starter produces a
// full BotBuilder that already passes validateSpec — so a new user can deploy a
// working alert without AI (and without inventing a prompt that asks for trading).

import { defaultDeliveriesFor, type Delivery } from '~/bots/contract'
import type { BotBuilder } from '~/bots/builder'

export interface StarterConnection {
  id: string
  providerId: string
  accountId?: string | null
}

export interface BotStarter {
  id: string
  icon: string
  /** i18n key under bots.starters.<id>.title */
  titleKey: string
  /** i18n key under bots.starters.<id>.body */
  bodyKey: string
  /** Only offer when the user has a matching cloud broker enabled. */
  requiresAccount?: boolean
  build: (opts?: { connection?: StarterConnection | null }) => BotBuilder
}

function base(partial: Omit<BotBuilder, 'id' | 'delivery' | 'dbSink'> & { delivery?: Delivery[] }): BotBuilder {
  const { delivery, ...rest } = partial
  return {
    id: null,
    ...rest,
    delivery: delivery ?? defaultDeliveriesFor(rest.processor),
    // Recipes never preselect a database — that needs a connection + table only the
    // user can name, so the db output stays unwired until they open it.
    dbSink: null
  }
}

/** Starter catalog — order is the UI order (most common first). */
export const BOT_STARTERS: readonly BotStarter[] = [
  {
    id: 'btcDrop',
    icon: 'i-lucide-trending-down',
    titleKey: 'bots.starters.btcDrop.title',
    bodyKey: 'bots.starters.btcDrop.body',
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
    id: 'btcDigest',
    icon: 'i-lucide-newspaper',
    titleKey: 'bots.starters.btcDigest.title',
    bodyKey: 'bots.starters.btcDigest.body',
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
    id: 'maCross',
    icon: 'i-lucide-git-fork',
    titleKey: 'bots.starters.maCross.title',
    bodyKey: 'bots.starters.maCross.body',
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
    id: 'newTrade',
    icon: 'i-lucide-briefcase',
    titleKey: 'bots.starters.newTrade.title',
    bodyKey: 'bots.starters.newTrade.body',
    requiresAccount: true,
    build: ({ connection } = {}) => base({
      title: 'New OANDA trade',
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
  }
]

/** Starters the user can actually run right now (account ones need a cloud broker). */
export function availableStarters(connections: StarterConnection[]): BotStarter[] {
  return BOT_STARTERS.filter((s) => {
    if (!s.requiresAccount) return true
    return connections.some((c) => c.providerId === 'oanda')
  })
}

/** Pick the cloud connection a starter should attach (first OANDA match). */
export function connectionForStarter(
  starter: BotStarter,
  connections: StarterConnection[]
): StarterConnection | null {
  if (!starter.requiresAccount) return null
  return connections.find((c) => c.providerId === 'oanda') ?? null
}
