// The bot, read back as one plain sentence — "Every 15m: alert when BTCUSDT
// close is above 4000 → Inbox". Shared by the guided form's live summary strip
// and the deploy confirmation dialog, so the two can never phrase a bot
// differently. Pure: i18n comes in as a function.

import type { BotBuilder } from '~/bots/builder'
import type { Delivery } from '~/bots/contract'

type Translate = (key: string, params?: Record<string, string>) => string

/** The condition/action clause for the current processor + params. */
export function summarizeAction(b: BotBuilder, t: Translate, watchedName: string): string {
  const p = b.params
  const symbol = watchedName
  switch (b.processor) {
    case 'threshold':
      return t('bots.summary.threshold', { symbol, field: String(p.field ?? 'close'), op: t('bots.op.' + String(p.op ?? 'gt')), value: String(p.value ?? 0) })
    case 'change':
      return t('bots.summary.change', { symbol, direction: t('bots.dir.' + String(p.direction ?? 'both')), pct: String(p.pct ?? 0), lookback: String(p.lookback ?? 0) })
    case 'crossover':
      return t('bots.summary.crossover', { symbol, fast: String(p.fast ?? 9), slow: String(p.slow ?? 21) })
    case 'rsi':
      return t('bots.summary.rsi', { symbol, period: String(p.period ?? 14), direction: t('bots.dir.' + String(p.direction ?? 'below')), level: String(p.level ?? 30) })
    case 'volume-spike':
      return t('bots.summary.volumeSpike', { symbol, factor: String(p.factor ?? 3) })
    case 'digest':
      return t('bots.summary.digest', { symbol })
    case 'new-trade':
      return t('bots.summary.newTrade', { name: symbol })
    case 'wallet-activity':
      return t('bots.summary.walletActivity', { name: symbol })
    case 'wallet-balance':
      return t('bots.summary.walletBalance', { name: symbol, pct: String(p.pct ?? 5) })
  }
  return ''
}

/** The full sentence: cadence + action + delivery targets. `watchedName` is the
 *  symbol for candle bots, or the connection label for account bots. */
export function summarizeBuilder(b: BotBuilder, t: Translate, watchedName: string): string {
  const label: Record<Delivery, string> = {
    notify: t('bots.node.outNotify'),
    bus: t('bots.node.outBus'),
    webhook: t('bots.node.outWebhook'),
    db: t('bots.node.outDb')
  }
  return t('bots.summary.frame', {
    schedule: b.schedule,
    action: summarizeAction(b, t, watchedName),
    targets: b.delivery.map((d) => label[d]).join(' + ')
  })
}
