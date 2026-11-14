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

// ── The home screen it sits on ──────────────────────────────────────────────
// Presentation only: the preview sheet shows the widget on a phone's home screen,
// the 9:16 phone the rest of the app's widget cards wear, 390 points wide (the
// same 6.1" phone as above). The widget keeps its real size; it snaps into the
// four-column icon grid the way iOS places it (small 2×2 cells, medium 4×2, large
// 4×4). Only the widget is real — the app icons and the dock are placeholders.

export const HOME_SCREEN_POINTS = { w: 390, h: (390 * 16) / 9 }
/** An app icon's side, in points. */
export const HOME_SCREEN_ICON = 60

const GRID_LEFT = 26 // (390 − 338) / 2: medium and large widgets sit centred
const GRID_TOP = 70 // under the status bar
const COLUMNS = 4
const COLUMN_PITCH = 90 // a small widget = one pitch + a 68-point cell = 158
const ROW_PITCH = 98 // a large widget = three pitches + a 60-point cell = 354
const CELL_W = 68
const DOCK_H = 92
const DOCK_INSET = 12

const WIDGET_CELLS: Record<HomeWidgetSize, { cols: number, rows: number }> = {
  small: { cols: 2, rows: 2 },
  medium: { cols: 4, rows: 2 },
  large: { cols: 4, rows: 4 }
}

export interface HomeScreenPoint { x: number, y: number }

export interface HomeScreenLayout {
  /** The widget's top-left corner; its size is HOME_WIDGET_POINTS[size]. */
  widget: HomeScreenPoint
  /** Placeholder app icons: the cells beside the widget and one row under it. */
  icons: HomeScreenPoint[]
  dock: { y: number, h: number, icons: HomeScreenPoint[] }
}

const iconX = (col: number) => GRID_LEFT + col * COLUMN_PITCH + (CELL_W - HOME_SCREEN_ICON) / 2

/** Where the widget and the placeholder icons sit on the home screen, in points. */
export function homeScreenLayout(size: HomeWidgetSize): HomeScreenLayout {
  const span = WIDGET_CELLS[size]
  const icons: HomeScreenPoint[] = []
  for (let row = 0; row <= span.rows; row++) {
    for (let col = 0; col < COLUMNS; col++) {
      if (row < span.rows && col < span.cols) continue
      icons.push({ x: iconX(col), y: GRID_TOP + row * ROW_PITCH })
    }
  }
  const dockY = HOME_SCREEN_POINTS.h - DOCK_INSET - DOCK_H
  return {
    widget: { x: GRID_LEFT, y: GRID_TOP },
    icons,
    dock: {
      y: dockY,
      h: DOCK_H,
      icons: Array.from({ length: COLUMNS }, (_, col) => ({ x: iconX(col), y: dockY + (DOCK_H - HOME_SCREEN_ICON) / 2 }))
    }
  }
}
