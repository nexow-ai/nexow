// Small display helpers shared by the DAO components.

import type { DaoProposalState } from './states'

type BadgeColor = 'primary' | 'success' | 'warning' | 'error' | 'neutral' | 'info'

export function daoStateColor(state: DaoProposalState): BadgeColor {
  switch (state) {
    case 'voting': return 'primary'
    case 'cooloff': return 'info'
    case 'succeeded':
    case 'completed': return 'success'
    case 'executing':
    case 'submitting': return 'warning'
    case 'defeated':
    case 'vetoed':
    case 'tampered':
    case 'failed': return 'error'
    default: return 'neutral'
  }
}

type Translate = (key: string, values?: Record<string, unknown>) => string

/** "3d 4h left" / "2h 5m left" / "12m left" / "ending…" for an ISO deadline. */
export function daoTimeLeft(iso: string, t: Translate, now = Date.now()): string {
  const ms = Date.parse(iso) - now
  if (!Number.isFinite(ms) || ms <= 0) return t('community.dao.time.ending')
  const minutes = Math.floor(ms / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return t('community.dao.time.daysHours', { d: days, h: hours })
  if (hours > 0) return t('community.dao.time.hoursMinutes', { h: hours, m: mins })
  return t('community.dao.time.minutes', { m: Math.max(1, mins) })
}

/** Lamports → SOL with 3 decimals. */
export function lamportsToSol(lamports: number): string {
  return (lamports / 1_000_000_000).toLocaleString(undefined, { maximumFractionDigits: 3 })
}
