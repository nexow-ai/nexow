// Device-local history of every toast the app has actually shown. The notify
// sink (plugins/notify.client.ts) records each notice AFTER the identical-title
// throttle, so the log matches what the user saw on screen; Account → Notices
// renders it. Toasts are ephemeral chrome, not content — the history stays in
// localStorage (capped ring buffer), never replicated.

import type { AppNotice, NotifyLevel } from '~/utils/notify'

export interface NoticeHistoryEntry {
  id: string
  /** Epoch ms when the toast was shown. */
  at: number
  level: NotifyLevel
  title: string
  description?: string
}

const HISTORY_CAP = 200

function isEntryArray(v: unknown): v is NoticeHistoryEntry[] {
  return Array.isArray(v) && v.every((e) =>
    !!e && typeof e === 'object'
    && typeof (e as NoticeHistoryEntry).at === 'number'
    && typeof (e as NoticeHistoryEntry).title === 'string'
  )
}

export function useNoticeHistory() {
  // Newest first. The persistence watch is shallow — always replace the array.
  const entries = usePersistedJsonState<NoticeHistoryEntry[]>(
    'nexow-notice-history',
    () => [],
    isEntryArray
  )

  function record(n: AppNotice) {
    const entry: NoticeHistoryEntry = {
      id: crypto.randomUUID(),
      at: Date.now(),
      level: n.level,
      title: n.title,
      ...(n.description ? { description: n.description } : {})
    }
    entries.value = [entry, ...entries.value].slice(0, HISTORY_CAP)
  }

  function clear() {
    entries.value = []
  }

  return { entries, record, clear }
}
