// A widget's auto-trade consent, as the browser uses it — see WidgetRecord.autoTrade.
//
// One consent per widget, given behind the trade & risk warning (the order dialog's
// "don't ask again", or Approve on a widget whose agents can trade). It covers both
// places a widget trades: its orders here skip the dialog, and its cloud agents may
// trade while the app is closed (the server reads the same head field). Every trade
// either way is announced: a toast, and a row in Account → Notices.

import type { NoticeEvent } from '~/account/noticeEvent'
import { englishTradeWords, localizedTradeNotice, tradeNoticeInput, type TradeFact } from '~/account/tradeNotice'
import { notify } from '~/utils/notify'
import { getWidgetRecord, setWidgetAutoTrade } from '~/widgets/db'

type T = (key: string, named?: Record<string, unknown>) => string

function translator(): T {
  try {
    const i18n = tryUseNuxtApp()?.$i18n as { t: T; te: (key: string) => boolean } | undefined
    // A missing key comes back as itself (a venue's own status word), without a warning.
    if (i18n) return (key, named) => (i18n.te(key) ? i18n.t(key, named ?? {}) : key)
  } catch { /* no Nuxt app (tests): English below */ }
  return (key, named) => FALLBACK[key]
    ? FALLBACK[key]!.replace(/\{(\w+)\}/g, (_, k: string) => String(named?.[k] ?? ''))
    : englishTradeWords(key, named)
}

const FALLBACK: Record<string, string> = {
  'widget.autoTrade.stop': 'Stop auto-trading',
  'widget.autoTrade.stopped': 'Auto-trading is off for this widget. Its next order will ask first.',
  'widget.autoTrade.whileAway': 'Your widgets traded {n} time(s) while Nexow was closed — see Account → Notices.'
}

export async function hasAutoTrade(widgetId: string): Promise<boolean> {
  const record = await getWidgetRecord(widgetId).catch(() => undefined)
  return typeof record?.autoTrade?.at === 'number'
}

export async function allowAutoTrade(widgetId: string): Promise<void> {
  await setWidgetAutoTrade(widgetId, true)
}

export async function stopAutoTrade(widgetId: string): Promise<void> {
  await setWidgetAutoTrade(widgetId, false)
  notify({ level: 'info', source: 'trading', title: translator()('widget.autoTrade.stopped'), record: false, force: true })
}

/**
 * Toast one trade, and record it in Notices unless `record: false` (a cloud trade's row
 * is already there, written by the server). A trade that went through without asking —
 * auto-approved here or placed by a cloud agent — carries "Stop auto-trading".
 */
export function announceTrade(fact: TradeFact, opts: { record?: boolean } = {}): void {
  const t = translator()
  const { widgetId } = fact
  const notice = tradeNoticeInput(fact)
  notify({
    ...notice,
    // In the reader's language; the row's meta keeps the facts for Notices to re-word.
    ...localizedTradeNotice(notice, t),
    force: true,
    ...(opts.record === false ? { record: false } : {}),
    ...((fact.auto || fact.cloud) && widgetId
      ? { actions: [{ label: t('widget.autoTrade.stop'), onClick: () => { void stopAutoTrade(widgetId) } }] }
      : {})
  })
}

/** Newest cloud-trade notice already toasted on this device. */
const TOASTED_KEY = 'nexow-trades-toasted'
/** One burst of trades must not bury the screen in toasts. */
const MAX_LIVE_TOASTS = 5

function readMark(): number {
  try {
    const v = Number(localStorage.getItem(TOASTED_KEY))
    return Number.isFinite(v) ? v : 0
  } catch {
    return 0
  }
}

/**
 * Toast the trades a cloud agent placed — rows the server wrote to Notices (meta.cloud).
 * One placed during this session gets its own toast, as if it had happened here; the ones
 * placed while the app was closed are summed up in ONE toast. Neither is recorded again:
 * the row is already in the history. `seen` (the Notices tab's watermark) and this
 * device's own mark keep a trade from being announced twice.
 */
export function toastCloudTrades(events: readonly NoticeEvent[], o: { sessionStart: number; seen: number }): void {
  const mark = Math.max(o.seen, readMark())
  const unseen = events.filter((e) => e.at > mark)
  if (!unseen.length) return
  const live = unseen.filter((e) => e.at >= o.sessionStart)
  const away = unseen.filter((e) => e.at < o.sessionStart)
  const t = translator()
  for (const e of live.slice(0, MAX_LIVE_TOASTS)) {
    const widgetId = typeof e.meta?.widgetId === 'string' ? e.meta.widgetId : null
    const words = localizedTradeNotice(e, t)
    notify({
      level: e.level,
      kind: e.kind,
      source: e.source,
      title: words.title,
      ...(words.description ? { description: words.description } : {}),
      record: false,
      force: true,
      ...(widgetId ? { actions: [{ label: t('widget.autoTrade.stop'), onClick: () => { void stopAutoTrade(widgetId) } }] } : {})
    })
  }
  if (away.length) {
    notify({ level: 'info', source: 'trading', title: t('widget.autoTrade.whileAway', { n: away.length }), record: false, force: true, duration: 0 })
  }
  try {
    localStorage.setItem(TOASTED_KEY, String(Math.max(...unseen.map((e) => e.at))))
  } catch { /* private mode: the Notices watermark still bounds the repeats */ }
}
