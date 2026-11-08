// The "glance": the small structured summary a widget publishes for the native
// home screen widgets (iOS WidgetKit, Android Glance).
//
// WHY A SUMMARY AND NOT THE WIDGET. A Nexow widget is HTML/JS running in a
// sandbox. A home screen widget cannot run either: iOS draws SwiftUI from a
// timeline, Android draws RemoteViews. So the widget describes what matters in
// a few fields — a value, a list, a progress — and generic native templates
// draw it. The widget calls ctx.glance.set(payload) when its data changes; the
// host sends it to POST /api/widgets/glance, which validates it HERE and stores
// it as the `glance` doc of that widget in user_docs. The mobile app reads that
// doc and hands it to the native widget.
//
// Shared by the sandbox host, the server route and the tests, so the shape the
// widget is told about (widgetPrompt.ts) and the shape that is stored can't
// drift. The Swift and Kotlin readers in nexow-mobile re-state these field
// names; keep them in step — that's why the shape is deliberately small.
//
// EVERYTHING HERE IS LOCK-SCREEN TEXT. A home screen widget is visible without
// unlocking the phone, so a glance is never a secret: strings are clamped,
// control characters flattened, and the whole payload capped at 4 KB.

export const GLANCE_VERSION = 1

/** Hard cap on the stored payload, JSON-encoded. */
export const GLANCE_MAX_BYTES = 4096

export type GlanceTemplate = 'metric' | 'progress' | 'list' | 'sparkline' | 'countdown' | 'quote'

export const GLANCE_TEMPLATES: readonly GlanceTemplate[] = [
  'metric',
  'progress',
  'list',
  'sparkline',
  'countdown',
  'quote'
] as const

/** Named accents the native templates map to system colors (light and dark). */
export const GLANCE_ACCENTS = ['blue', 'green', 'orange', 'red', 'purple', 'pink', 'teal', 'yellow', 'gray'] as const
export type GlanceAccentName = (typeof GLANCE_ACCENTS)[number]

export type GlanceTrend = 'up' | 'down' | 'flat'
export type GlanceItemState = 'good' | 'bad' | 'warn' | 'neutral' | 'done'

export interface GlanceDelta {
  /** Display text, e.g. "+2.4%" or "−3". */
  text: string
  trend: GlanceTrend
  /** Whether this direction is good news (green) or bad news (red). Default: up is good. */
  good?: boolean
}

export interface GlanceListItem {
  label: string
  value?: string
  state?: GlanceItemState
}

interface GlanceBase {
  v: typeof GLANCE_VERSION
  template: GlanceTemplate
  title?: string
  /** A named accent or #RRGGBB. */
  accent?: string
  /** Server clock, unix ms. Set by the server, never trusted from the widget. */
  updatedAt: number
  /** Seconds after updatedAt when the data is too old to show as current. */
  staleAfter?: number
}

export interface GlanceMetric extends GlanceBase {
  template: 'metric'
  value: string
  unit?: string
  delta?: GlanceDelta
  subtitle?: string
}

export interface GlanceProgress extends GlanceBase {
  template: 'progress'
  value: number
  goal: number
  label?: string
  unit?: string
  style?: 'ring' | 'bar'
}

export interface GlanceList extends GlanceBase {
  template: 'list'
  items: GlanceListItem[]
}

export interface GlanceSparkline extends GlanceBase {
  template: 'sparkline'
  points: number[]
  value?: string
  unit?: string
  delta?: GlanceDelta
}

export interface GlanceCountdown extends GlanceBase {
  template: 'countdown'
  /** Target instant, unix ms. */
  target: number
  label?: string
}

export interface GlanceQuote extends GlanceBase {
  template: 'quote'
  text: string
  author?: string
}

export type Glance = GlanceMetric | GlanceProgress | GlanceList | GlanceSparkline | GlanceCountdown | GlanceQuote

export type GlanceResult = { ok: true; glance: Glance } | { ok: false; error: string }

export const GLANCE_LIMITS = {
  title: 40,
  value: 16,
  unit: 8,
  subtitle: 60,
  label: 40,
  deltaText: 12,
  listItems: 5,
  sparkPoints: 48,
  quote: 200,
  author: 60,
  /** One week: past that a home screen widget should say it's old, not pretend. */
  staleAfterMax: 7 * 24 * 3600
} as const

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]+/g
const HEX = /^#[0-9a-fA-F]{6}$/

/** Flatten, trim and clamp one display string; '' when there is nothing to show. */
export function clampGlanceText(input: unknown, max: number): string {
  if (typeof input === 'number' && Number.isFinite(input)) input = String(input)
  if (typeof input !== 'string') return ''
  const flat = input.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim()
  const chars = [...flat]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : flat
}

function optionalText(input: unknown, max: number): string | undefined {
  const text = clampGlanceText(input, max)
  return text ? text : undefined
}

function finite(input: unknown): number | null {
  const n = typeof input === 'string' && input.trim() !== '' ? Number(input) : input
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

function accentOf(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const value = input.trim()
  if ((GLANCE_ACCENTS as readonly string[]).includes(value)) return value
  return HEX.test(value) ? value.toLowerCase() : undefined
}

function deltaOf(input: unknown): GlanceDelta | undefined {
  if (input === null || input === undefined) return undefined
  if (typeof input === 'string' || typeof input === 'number') {
    const text = clampGlanceText(input, GLANCE_LIMITS.deltaText)
    if (!text) return undefined
    const n = finite(String(input).replace(/[^0-9.+\-−]/g, '').replace('−', '-'))
    return { text, trend: n === null || n === 0 ? 'flat' : n > 0 ? 'up' : 'down' }
  }
  if (typeof input !== 'object') return undefined
  const d = input as Record<string, unknown>
  const text = clampGlanceText(d.text ?? d.value, GLANCE_LIMITS.deltaText)
  if (!text) return undefined
  const trend: GlanceTrend = d.trend === 'up' || d.trend === 'down' || d.trend === 'flat' ? d.trend : 'flat'
  return typeof d.good === 'boolean' ? { text, trend, good: d.good } : { text, trend }
}

function targetOf(input: unknown): number | null {
  if (typeof input === 'number' && Number.isFinite(input)) {
    // Seconds are a common slip; nothing real is scheduled before 2001 in ms.
    return input < 1e12 ? Math.round(input * 1000) : Math.round(input)
  }
  if (typeof input === 'string' && input.trim()) {
    const ms = Date.parse(input)
    return Number.isFinite(ms) ? ms : null
  }
  if (input instanceof Date && Number.isFinite(input.getTime())) return input.getTime()
  return null
}

function itemStateOf(input: unknown): GlanceItemState | undefined {
  return input === 'good' || input === 'bad' || input === 'warn' || input === 'neutral' || input === 'done'
    ? input
    : undefined
}

/** Drop undefined fields so the stored JSON (and its byte count) stays honest. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}

/**
 * Validate and normalize what a widget handed to ctx.glance.set.
 *
 * Lenient where a generated widget is likely to slip (a number where text is
 * expected, seconds instead of ms, a too-long title — clamped, not refused) and
 * strict where the native template could not draw it (unknown template, no
 * value, an empty list). [now] stamps updatedAt: the widget's clock is never
 * trusted.
 */
export function normalizeGlance(input: unknown, now: number = Date.now()): GlanceResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'ctx.glance.set: pass an object like { template: "metric", value: 42 }' }
  }
  const raw = input as Record<string, unknown>
  const template = raw.template
  if (typeof template !== 'string' || !(GLANCE_TEMPLATES as readonly string[]).includes(template)) {
    return { ok: false, error: `ctx.glance.set: template must be one of ${GLANCE_TEMPLATES.join(', ')}` }
  }

  const staleRaw = finite(raw.staleAfter)
  const base = {
    v: GLANCE_VERSION as typeof GLANCE_VERSION,
    title: optionalText(raw.title, GLANCE_LIMITS.title),
    accent: accentOf(raw.accent),
    updatedAt: now,
    staleAfter:
      staleRaw !== null && staleRaw > 0 ? Math.min(Math.round(staleRaw), GLANCE_LIMITS.staleAfterMax) : undefined
  }

  let glance: Glance
  switch (template as GlanceTemplate) {
    case 'metric': {
      const value = clampGlanceText(raw.value, GLANCE_LIMITS.value)
      if (!value) return { ok: false, error: 'ctx.glance.set: a metric needs a value' }
      glance = {
        ...base,
        template: 'metric',
        value,
        unit: optionalText(raw.unit, GLANCE_LIMITS.unit),
        delta: deltaOf(raw.delta),
        subtitle: optionalText(raw.subtitle, GLANCE_LIMITS.subtitle)
      }
      break
    }
    case 'progress': {
      const value = finite(raw.value)
      const goal = finite(raw.goal)
      if (value === null || goal === null || goal <= 0) {
        return { ok: false, error: 'ctx.glance.set: a progress needs a numeric value and a goal above 0' }
      }
      glance = {
        ...base,
        template: 'progress',
        value: Math.max(0, value),
        goal,
        label: optionalText(raw.label, GLANCE_LIMITS.label),
        unit: optionalText(raw.unit, GLANCE_LIMITS.unit),
        style: raw.style === 'bar' ? 'bar' : raw.style === 'ring' ? 'ring' : undefined
      }
      break
    }
    case 'list': {
      const source = Array.isArray(raw.items) ? raw.items : []
      const items: GlanceListItem[] = []
      for (const entry of source) {
        if (items.length >= GLANCE_LIMITS.listItems) break
        const e = typeof entry === 'string' || typeof entry === 'number' ? { label: entry } : entry
        if (!e || typeof e !== 'object') continue
        const r = e as Record<string, unknown>
        const label = clampGlanceText(r.label ?? r.title ?? r.name, GLANCE_LIMITS.label)
        if (!label) continue
        items.push(
          compact({
            label,
            value: optionalText(r.value, GLANCE_LIMITS.value),
            state: itemStateOf(r.state)
          })
        )
      }
      if (!items.length) return { ok: false, error: 'ctx.glance.set: a list needs at least one item with a label' }
      glance = { ...base, template: 'list', items }
      break
    }
    case 'sparkline': {
      const source = Array.isArray(raw.points) ? raw.points : []
      const points = source
        .map(finite)
        .filter((n): n is number => n !== null)
        .slice(-GLANCE_LIMITS.sparkPoints)
        .map((n) => Math.round(n * 1e4) / 1e4)
      if (points.length < 2) return { ok: false, error: 'ctx.glance.set: a sparkline needs at least 2 numeric points' }
      glance = {
        ...base,
        template: 'sparkline',
        points,
        value: optionalText(raw.value, GLANCE_LIMITS.value),
        unit: optionalText(raw.unit, GLANCE_LIMITS.unit),
        delta: deltaOf(raw.delta)
      }
      break
    }
    case 'countdown': {
      const target = targetOf(raw.target)
      if (target === null) return { ok: false, error: 'ctx.glance.set: a countdown needs a target date' }
      glance = { ...base, template: 'countdown', target, label: optionalText(raw.label, GLANCE_LIMITS.label) }
      break
    }
    case 'quote': {
      const text = clampGlanceText(raw.text, GLANCE_LIMITS.quote)
      if (!text) return { ok: false, error: 'ctx.glance.set: a quote needs text' }
      glance = { ...base, template: 'quote', text, author: optionalText(raw.author, GLANCE_LIMITS.author) }
      break
    }
  }

  glance = compact(glance)
  if (glanceBytes(glance) > GLANCE_MAX_BYTES) {
    return { ok: false, error: `ctx.glance.set: the glance is over ${GLANCE_MAX_BYTES} bytes` }
  }
  return { ok: true, glance }
}

export function glanceBytes(glance: unknown): number {
  return new TextEncoder().encode(JSON.stringify(glance)).length
}

/** Same content, ignoring when it was stamped: no write, no push for a repeat. */
export function sameGlance(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const strip = (g: object) => JSON.stringify({ ...g, updatedAt: 0 })
  return strip(a) === strip(b)
}
