// The NOTICE a trade leaves behind — one shape for the browser bridge and the cloud agents.
//
// Every order or close a widget makes, confirmed, auto-approved or placed by a cloud agent
// while the app was closed, becomes one `alert` row in Account → Notices (and a toast when
// the app is open). Pure and dependency-free so the server's executor builds the same row.
//
// The server cannot know the reader's language, so the row keeps its FACTS in `meta` and
// an English title as the fallback; the app re-words it in the reader's language
// (localizedTradeNotice) wherever it shows one.

import type { NoticeInput } from './noticeEvent'

export const TRADE_NOTICE_SOURCE = 'trading'

export interface TradeFact {
  widgetId?: string | null
  widgetTitle?: string | null
  /** The declared agent that traded, in a multi-agent widget. */
  agent?: string | null
  venue: string
  action: 'order' | 'close'
  symbol: string
  /** 'buy' | 'sell' for an order; 'long' | 'short' for a close, when known. */
  side?: string | null
  /** Absolute size. */
  units?: number | null
  status?: string | null
  price?: number | null
  reason?: string | null
  orderId?: string | null
  /** Went through without the confirmation dialog (the widget's auto-trade consent). */
  auto: boolean
  /** Placed by a cloud agent, not this browser. */
  cloud: boolean
}

export type Translate = (key: string, named?: Record<string, unknown>) => string

const K = 'widget.autoTrade.notice'
/** The English words — the stored fallback, and en.json's `widget.autoTrade.notice`. */
const EN: Record<string, string> = {
  [`${K}.order`]: '{who}: {side} {size}{symbol}',
  [`${K}.close`]: '{who}: closed {symbol}',
  [`${K}.closeSide`]: '{who}: closed {side} {symbol}',
  [`${K}.someone`]: 'A widget',
  [`${K}.side.buy`]: 'BUY',
  [`${K}.side.sell`]: 'SELL',
  [`${K}.side.long`]: 'long',
  [`${K}.side.short`]: 'short',
  [`${K}.status.filled`]: 'filled',
  [`${K}.status.pending`]: 'pending',
  [`${K}.status.accepted`]: 'accepted',
  [`${K}.status.cancelled`]: 'cancelled',
  [`${K}.status.rejected`]: 'rejected',
  [`${K}.status.unknown`]: 'unknown',
  [`${K}.status.sent`]: 'sent',
  [`${K}.cloud`]: 'cloud',
  [`${K}.auto`]: 'auto'
}
/** English for this module's keys (anything else comes back as its key, like vue-i18n). */
export const englishTradeWords: Translate = (key, named) =>
  (EN[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => String(named?.[k] ?? ''))

const FAILED = new Set(['rejected', 'cancelled'])

/** A word for a value, or the value itself when there is no word for it (a venue's own status). */
function word(t: Translate, key: string, raw: string): string {
  const out = t(key)
  return out === key ? raw : out
}

function wording(f: TradeFact, t: Translate): { title: string; description: string } {
  const who = [f.widgetTitle?.trim() || t(`${K}.someone`), f.agent?.trim()].filter(Boolean).join(' · ')
  const status = f.status || 'sent'
  let title: string
  if (f.action === 'close') {
    title = f.side
      ? t(`${K}.closeSide`, { who, side: word(t, `${K}.side.${f.side}`, f.side), symbol: f.symbol })
      : t(`${K}.close`, { who, symbol: f.symbol })
  } else {
    const side = f.side || 'buy'
    const size = f.units != null && Number.isFinite(f.units) ? `${Math.abs(f.units)} ` : ''
    title = t(`${K}.order`, { who, side: word(t, `${K}.side.${side}`, side.toUpperCase()), size, symbol: f.symbol })
  }
  const description = [
    f.venue,
    `${word(t, `${K}.status.${status}`, status)}${f.price != null && Number.isFinite(f.price) ? ` @ ${f.price}` : ''}${f.reason ? ` (${f.reason})` : ''}`,
    f.cloud ? t(`${K}.cloud`) : f.auto ? t(`${K}.auto`) : null
  ].filter(Boolean).join(' · ')
  return { title, description }
}

export function tradeNoticeInput(f: TradeFact): NoticeInput {
  const status = f.status || 'sent'
  const meta: Record<string, string | number | boolean> = {
    venue: f.venue,
    action: f.action,
    symbol: f.symbol,
    status,
    auto: f.auto,
    cloud: f.cloud
  }
  if (f.widgetId) meta.widgetId = f.widgetId
  if (f.widgetTitle?.trim()) meta.widget = f.widgetTitle.trim()
  if (f.agent) meta.agent = f.agent
  if (f.side) meta.side = f.side
  if (f.units != null && Number.isFinite(f.units)) meta.units = Math.abs(f.units)
  if (f.price != null && Number.isFinite(f.price)) meta.price = f.price
  if (f.reason) meta.reason = f.reason
  if (f.orderId) meta.orderId = f.orderId

  return {
    level: FAILED.has(status) ? 'warn' : 'success',
    kind: 'alert',
    source: TRADE_NOTICE_SOURCE,
    ...wording(f, englishTradeWords),
    meta
  }
}

/**
 * A stored notice's words in the reader's language: a trade row is re-worded from its
 * meta; anything else (or a trade row too old to carry its facts) keeps its own text.
 */
export function localizedTradeNotice(
  e: { source: string; title: string; description?: string; meta?: Record<string, string | number | boolean> },
  t: Translate
): { title: string; description?: string } {
  const m = e.meta
  if (e.source !== TRADE_NOTICE_SOURCE || !m || typeof m.venue !== 'string' || typeof m.symbol !== 'string') {
    return { title: e.title, ...(e.description ? { description: e.description } : {}) }
  }
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  return wording({
    widgetTitle: str(m.widget),
    agent: str(m.agent),
    venue: m.venue,
    action: m.action === 'close' ? 'close' : 'order',
    symbol: m.symbol,
    side: str(m.side),
    units: typeof m.units === 'number' ? m.units : null,
    status: str(m.status),
    price: typeof m.price === 'number' ? m.price : null,
    reason: str(m.reason),
    auto: m.auto === true,
    cloud: m.cloud === true
  }, t)
}
