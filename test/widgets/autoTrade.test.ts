// @vitest-environment happy-dom
//
// Every trade a widget makes is announced: one Notices row + a toast, built the same way
// in the browser and on the server (tradeNoticeInput). A cloud agent's trade arrives as a
// row the server already wrote, so the browser toasts it WITHOUT recording it again — one
// toast each while the app is open, one summary for what happened while it was closed,
// and never the same trade twice.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { localizedTradeNotice, tradeNoticeInput } from '~/account/tradeNotice'
import type { NoticeEvent } from '~/account/noticeEvent'
import { clearNotifyThrottle, registerNotifySink, type AppNotice } from '~/utils/notify'

vi.mock('~/widgets/db', () => ({ getWidgetRecord: vi.fn(), setWidgetAutoTrade: vi.fn(async () => undefined) }))
const { announceTrade, toastCloudTrades } = await import('~/widgets/autoTrade')

const shown: AppNotice[] = []
beforeEach(() => {
  shown.length = 0
  clearNotifyThrottle()
  registerNotifySink((n) => shown.push(n))
  localStorage.clear()
})

function cloudRow(at: number, title = `trade ${at}`): NoticeEvent {
  return { id: `n-${at}`, at, level: 'success', kind: 'alert', source: 'trading', title, meta: { cloud: true, widgetId: 'w1' } }
}

describe('tradeNoticeInput', () => {
  it('names the widget and the agent, and keeps the facts as scalar meta', () => {
    const n = tradeNoticeInput({ widgetId: 'w1', widgetTitle: 'BTC Desk', agent: 'Trader', venue: 'binance', action: 'order', symbol: 'BTCUSDT', side: 'sell', units: -0.5, status: 'filled', price: 64000, auto: true, cloud: true })
    expect(n).toMatchObject({ kind: 'alert', source: 'trading', level: 'success', title: 'BTC Desk · Trader: SELL 0.5 BTCUSDT' })
    expect(n.description).toBe('binance · filled @ 64000 · cloud')
    expect(n.meta).toMatchObject({ widgetId: 'w1', units: 0.5, cloud: true, auto: true })
  })

  it('a rejected order is a warning; a close says what it closed', () => {
    expect(tradeNoticeInput({ venue: 'oanda', action: 'order', symbol: 'EUR_USD', side: 'buy', status: 'rejected', auto: false, cloud: false }).level).toBe('warn')
    expect(tradeNoticeInput({ widgetTitle: 'FX', venue: 'oanda', action: 'close', symbol: 'EUR_USD', side: 'long', auto: false, cloud: false }).title).toBe('FX: closed long EUR_USD')
  })
})

describe('localizedTradeNotice', () => {
  it('re-words a stored trade row from its facts in the reader\'s language; other rows keep their text', () => {
    const row = tradeNoticeInput({ widgetTitle: 'BTC Desk', venue: 'binance', action: 'order', symbol: 'BTCUSDT', side: 'buy', units: 1, status: 'filled', auto: false, cloud: true })
    const es: Record<string, string> = {
      'widget.autoTrade.notice.order': '{who}: {side} {size}{symbol}',
      'widget.autoTrade.notice.side.buy': 'COMPRA',
      'widget.autoTrade.notice.status.filled': 'ejecutada',
      'widget.autoTrade.notice.cloud': 'nube'
    }
    const t = (key: string, named?: Record<string, unknown>) => (es[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => String(named?.[k] ?? ''))
    expect(localizedTradeNotice({ ...row, title: row.title }, t)).toEqual({ title: 'BTC Desk: COMPRA 1 BTCUSDT', description: 'binance · ejecutada · nube' })
    expect(localizedTradeNotice({ source: 'app', title: 'Saved', description: 'ok' }, t)).toEqual({ title: 'Saved', description: 'ok' })
  })

  it('keeps a venue\'s own status word it has no translation for', () => {
    const row = tradeNoticeInput({ venue: 'kraken', action: 'order', symbol: 'XBT', side: 'buy', status: 'partially_filled', auto: false, cloud: false })
    expect(row.description).toBe('kraken · partially_filled')
  })
})

describe('announceTrade', () => {
  it('records and toasts; only a trade that skipped the dialog offers to stop auto-trading', () => {
    announceTrade({ widgetId: 'w1', widgetTitle: 'A', venue: 'binance', action: 'order', symbol: 'X', side: 'buy', auto: false, cloud: false })
    announceTrade({ widgetId: 'w1', widgetTitle: 'A', venue: 'binance', action: 'order', symbol: 'Y', side: 'buy', auto: true, cloud: false })
    expect(shown[0]!.record).toBeUndefined()
    expect(shown[0]!.actions).toBeUndefined()
    expect(shown[1]!.actions?.[0]?.label).toBe('Stop auto-trading')
  })
})

describe('toastCloudTrades', () => {
  it('toasts this session’s trades one by one, sums up the ones from while it was closed, records neither', () => {
    const session = 10_000
    toastCloudTrades([cloudRow(12_000), cloudRow(11_000), cloudRow(5_000), cloudRow(4_000)], { sessionStart: session, seen: 0 })
    expect(shown.map((n) => n.title)).toEqual(['trade 12000', 'trade 11000', 'Your widgets traded 2 time(s) while Nexow was closed — see Account → Notices.'])
    expect(shown.every((n) => n.record === false)).toBe(true)
  })

  it('never announces a trade twice, nor one already seen in Notices', () => {
    toastCloudTrades([cloudRow(5_000)], { sessionStart: 10_000, seen: 0 })
    toastCloudTrades([cloudRow(5_000)], { sessionStart: 10_000, seen: 0 })
    toastCloudTrades([cloudRow(3_000)], { sessionStart: 10_000, seen: 4_000 })
    expect(shown).toHaveLength(1)
  })
})
