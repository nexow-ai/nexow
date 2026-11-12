// What the phone's home screen widget will draw for a glance — the pieces of
// text and geometry the web preview (components/native/HomeWidgetPreview.vue)
// needs, computed the way the SwiftUI views in nexow-mobile
// (ios/NexowWidget/NexowWidget.swift) compute them. Pure, so the rules are
// tested once and the component stays a layout.

import type { Glance } from '~/native/glanceContract'

export type HomeWidgetSize = 'small' | 'medium' | 'large'

/** iPhone points (a 6.1" phone): what WidgetKit gives each size. */
export const HOME_WIDGET_POINTS: Record<HomeWidgetSize, { w: number, h: number }> = {
  small: { w: 158, h: 158 },
  medium: { w: 338, h: 158 },
  large: { w: 338, h: 354 }
}

const NAMED_ACCENTS: Record<string, string> = {
  blue: '#0A84FF', green: '#30D158', orange: '#FF9F0A', red: '#FF453A', purple: '#BF5AF2',
  pink: '#FF375F', teal: '#40C8E0', yellow: '#FFD60A', gray: '#8E8E93'
}

/** The glance's accent as a CSS colour; Nexow's teal when it names none. */
export function glanceAccent(accent: string | undefined, dark: boolean): string {
  if (accent && NAMED_ACCENTS[accent]) return NAMED_ACCENTS[accent]!
  if (accent && /^#[0-9a-f]{6}$/i.test(accent)) return accent
  return dark ? '#2DD4BF' : '#0D9488'
}

export function isGlanceStale(glance: Glance, now: number): boolean {
  return glance.staleAfter != null && now > glance.updatedAt + glance.staleAfter * 1000
}

/** "Updated 3 min ago", as the widget's footer says it. */
export function updatedLine(updatedAt: number, now: number): string {
  const min = Math.floor((now - updatedAt) / 60000)
  if (min < 1) return 'Updated just now'
  if (min < 60) return `Updated ${min} min ago`
  const h = Math.floor(min / 60)
  if (h < 24) return `Updated ${h} h ago`
  return `Updated ${Math.floor(h / 24)} d ago`
}

const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1))

export function progressText(value: number, goal: number): string {
  return `${fmt(value)}/${fmt(goal)}`
}

export function progressFraction(value: number, goal: number): number {
  return goal > 0 ? Math.min(Math.max(value / goal, 0), 1) : 0
}

/** Time left to [target]: "25 d", "3 h 12 min", "8 min", or "Now!". */
export function countdownText(target: number, now: number): string {
  const left = target - now
  if (left <= 0) return 'Now!'
  const min = Math.floor(left / 60000)
  if (min >= 1440) return `${Math.floor(min / 1440)} d`
  if (min >= 60) return `${Math.floor(min / 60)} h ${min % 60} min`
  return `${min} min`
}

/** A sparkline's polyline in a [w]×[h] box, highest point at the top. */
export function sparkPath(points: number[], w: number, h: number): string {
  if (points.length < 2) return ''
  const lo = Math.min(...points)
  const hi = Math.max(...points)
  const span = hi - lo || 1
  return points
    .map((p, i) => `${i ? 'L' : 'M'}${((w * i) / (points.length - 1)).toFixed(1)},${(h - ((p - lo) / span) * h).toFixed(1)}`)
    .join(' ')
}

/** How many list rows fit a size, as the extension keeps them. */
export function listRows(size: HomeWidgetSize): number {
  return size === 'small' ? 4 : 5
}
