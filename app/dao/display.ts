// Small display helpers shared by the DAO components.

import type { DaoProposalState } from './states'
import type { DaoBadge } from './types'
import { formatUsdc, fromBaseUnits } from '../marketplace/usdc'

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

/** Each proposal kind's mark: an icon and a tone (a CSS colour token family), so a
 *  ballot reads at a glance before its title does. */
export const DAO_KIND_STYLE: Record<string, { icon: string; tone: 'violet' | 'emerald' | 'amber' | 'sky' | 'rose' }> = {
  roadmap: { icon: 'i-lucide-map', tone: 'violet' },
  grant: { icon: 'i-lucide-gift', tone: 'emerald' },
  bounty: { icon: 'i-lucide-target', tone: 'amber' },
  revenue_share: { icon: 'i-lucide-percent', tone: 'sky' },
  bounty_payout: { icon: 'i-lucide-banknote', tone: 'rose' }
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

/**
 * A live countdown to an ISO deadline, for a ticking clock: "3d 04h", "2h 05m",
 * "4:09" under an hour (seconds matter when a vote lasts minutes), null once past.
 * Pure — the caller passes `now` from useDaoClock so it re-renders every second.
 */
export function daoCountdown(iso: string | null | undefined, now = Date.now()): { ms: number; label: string } | null {
  if (!iso) return null
  const ms = Date.parse(iso) - now
  if (!Number.isFinite(ms) || ms <= 0) return null
  const totalSeconds = Math.floor(ms / 1000)
  const days = Math.floor(totalSeconds / 86_400)
  const hours = Math.floor((totalSeconds % 86_400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (days > 0) return { ms, label: `${days}d ${pad(hours)}h` }
  if (hours > 0) return { ms, label: `${hours}h ${pad(minutes)}m` }
  return { ms, label: `${minutes}:${pad(seconds)}` }
}

/** Fraction (0..1) of a window that has elapsed — the ring around a countdown. */
export function daoElapsed(startIso: string | null | undefined, endIso: string | null | undefined, now = Date.now()): number {
  if (!startIso || !endIso) return 0
  const start = Date.parse(startIso)
  const end = Date.parse(endIso)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0
  return Math.min(1, Math.max(0, (now - start) / (end - start)))
}

/** Shown for a balance the chain could not be read for — never a fake 0. */
export const UNKNOWN_BALANCE = '—'

/** Lamports → SOL with 3 decimals; null (unread) → UNKNOWN_BALANCE. */
export function lamportsToSol(lamports: number | null): string {
  if (lamports == null) return UNKNOWN_BALANCE
  return (lamports / 1_000_000_000).toLocaleString(undefined, { maximumFractionDigits: 3 })
}

/** USDC base units → "12.5 USDC"; null (unread) → UNKNOWN_BALANCE; undefined (not
 *  loaded yet) → 0, as before. */
export function usdcUnitsLabel(units: string | null | undefined): string {
  if (units === null) return UNKNOWN_BALANCE
  return formatUsdc(fromBaseUnits(units ?? '0'))
}

/** Each badge's mark: an icon and a tone (the proposal-kind tone families). */
export const DAO_BADGE_STYLE: Record<DaoBadge, { icon: string; tone: 'violet' | 'emerald' | 'amber' | 'sky' | 'rose' }> = {
  founder: { icon: 'i-lucide-sprout', tone: 'emerald' },
  council: { icon: 'i-lucide-shield-check', tone: 'sky' },
  top3: { icon: 'i-lucide-crown', tone: 'amber' },
  streak10: { icon: 'i-lucide-flame', tone: 'rose' },
  streak3: { icon: 'i-lucide-flame', tone: 'amber' },
  voter50: { icon: 'i-lucide-medal', tone: 'violet' },
  voter10: { icon: 'i-lucide-vote', tone: 'violet' },
  proposer: { icon: 'i-lucide-lightbulb', tone: 'sky' }
}

/** A member's name as shown: display name, then @username, then a short wallet. */
export function daoPersonName(p: { displayName?: string | null; username: string | null; wallet?: string }): string {
  if (p.displayName) return p.displayName
  if (p.username) return `@${p.username}`
  return p.wallet ? `${p.wallet.slice(0, 4)}…${p.wallet.slice(-4)}` : '—'
}

/** What an avatar's initials come from: a real name, never "@" or a wallet prefix. */
export function daoFaceAlt(p: { displayName?: string | null; username: string | null; wallet?: string }): string {
  return p.displayName || p.username || p.wallet || '?'
}
