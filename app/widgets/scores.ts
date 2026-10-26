// GAME LEADERBOARDS — the host half of ctx.scores (the server half is
// supabase/migrations/0174_game_scores.sql).
//
// A mini-game widget submits a finished game's score and reads the world board of
// its GAME. The game is never named by widget code: the host derives the key, and
// it is the widget's LINEAGE id (app/widgets/lineage.ts), which every straight copy
// keeps — so a copy installed from the marketplace, a template or a share all land
// on one board — falling back to the widget's own id for a record that predates
// lineage. A fork (someone else editing the code) mints a new lineage, and so a new
// board: it may have changed the rules.
//
// Two transports answer the same two methods ('submit' and 'board'):
//   * the browser: supabase.rpc with the viewer's cookie session;
//   * the phone: the embed page runs inside the app's WebView with no cookie
//     session, so the request goes to the app through flutter_inappwebview's
//     JavaScript handler (MOBILE_SCORES_HANDLER). The app calls the same RPCs with
//     its own session, queues a score sent while offline and answers the last board
//     it loaded (`stale: true`) when the network is gone.
// Both hand back the RPCs' raw JSON, which is parsed HERE, once, so the shapes a
// widget sees cannot drift between the two.
//
// Pure module — no Nuxt, no I/O.

/** The handler the app registers on its WebView (nexow-mobile widget_frame.dart). */
export const MOBILE_SCORES_HANDLER = 'nexowScores'

/** The shape every game key has (lineage ids and widget ids are uuids). Pinned in
 *  the migration's check constraint too. */
const GAME_KEY = /^[A-Za-z0-9_-]{6,128}$/

export type ScoresPeriod = 'all' | 'week'

/** Why a submit did not count. 'unavailable' is local: no game key, no transport,
 *  or a server without 0174. */
export type ScoreRefusal =
  | 'signed_out'
  | 'invalid'
  | 'unknown_game'
  | 'rate_limited'
  | 'out_of_bounds'
  | 'closed'
  | 'unavailable'

export interface ScoreSubmitResult {
  ok: boolean
  reason?: ScoreRefusal
  /** True when the app kept the score to send later (offline). */
  queued?: boolean
  improved?: boolean
  best?: number
  weekBest?: number
  rank?: number | null
  total?: number
}

export interface ScoreEntry {
  rank: number
  userId: string
  name: string
  handle: string | null
  avatar: string | null
  score: number
  at: number | null
  /** This row is the viewer's own. */
  me: boolean
}

export interface ScoreMe {
  /** null when the viewer has no score on this board (yet). */
  rank: number | null
  total: number
  best: number | null
  at: number | null
}

export interface ScoreBoard {
  period: ScoresPeriod
  total: number
  top: ScoreEntry[]
  /** null when signed out. */
  me: ScoreMe | null
  /** The phone answered from the last board it loaded (offline). */
  stale?: boolean
  /** False when this widget has no board (no game key / no transport). */
  available: boolean
}

/** What the host sends the app's handler. */
export interface MobileScoresRequest {
  method: 'submit' | 'board'
  game: string
  score?: number
  period?: ScoresPeriod
  limit?: number
}

export function isGameKey(value: unknown): value is string {
  return typeof value === 'string' && GAME_KEY.test(value)
}

/** The board key for a widget: its lineage, else its own id (see the header). */
export function gameKeyFor(lineageId: string | null | undefined, widgetId?: string | null): string | null {
  if (isGameKey(lineageId)) return lineageId
  if (isGameKey(widgetId)) return widgetId
  return null
}

/** A score as the server takes it: a finite, non-negative integer (rounded). */
export function normalizeScore(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  const rounded = Math.round(n)
  if (rounded < 0 || rounded > Number.MAX_SAFE_INTEGER) return null
  return rounded
}

export function normalizePeriod(value: unknown): ScoresPeriod {
  return value === 'week' ? 'week' : 'all'
}

export function normalizeLimit(value: unknown, fallback = 10): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback
  return Math.min(Math.max(n, 1), 50)
}

const REFUSALS = new Set<ScoreRefusal>([
  'signed_out', 'invalid', 'unknown_game', 'rate_limited', 'out_of_bounds', 'closed', 'unavailable'
])

function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function time(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string') return null
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : null
}

export function emptyBoard(period: ScoresPeriod, available = false): ScoreBoard {
  return { period, total: 0, top: [], me: null, available }
}

/** The RPC's `{ period, total, top, me }` (or the app's copy of it), checked. */
export function parseBoard(raw: unknown, viewerId: string | null, period: ScoresPeriod = 'all'): ScoreBoard {
  const b = obj(raw)
  if (!b) return emptyBoard(period)
  const top: ScoreEntry[] = []
  for (const item of Array.isArray(b.top) ? b.top : []) {
    const r = obj(item)
    const userId = str(r?.userId)
    const score = num(r?.score)
    const rank = num(r?.rank)
    if (!r || !userId || score === null || rank === null) continue
    const handle = str(r.username)
    top.push({
      rank,
      userId,
      name: str(r.name) ?? handle ?? 'Player',
      handle,
      avatar: str(r.avatarUrl),
      score,
      at: time(r.at),
      me: !!viewerId && userId === viewerId
    })
  }
  const total = Math.max(num(b.total) ?? 0, top.length)
  const m = obj(b.me)
  const me: ScoreMe | null = m
    ? { rank: num(m.rank), total: num(m.total) ?? total, best: num(m.best), at: time(m.at) }
    : null
  return {
    period: normalizePeriod(b.period ?? period),
    total,
    top,
    me,
    ...(b.stale === true ? { stale: true } : {}),
    available: true
  }
}

/** The RPC's submit answer (or the app's), checked. */
export function parseSubmit(raw: unknown): ScoreSubmitResult {
  const r = obj(raw)
  if (!r) return { ok: false, reason: 'unavailable' }
  if (r.ok !== true) {
    const reason = typeof r.reason === 'string' && REFUSALS.has(r.reason as ScoreRefusal)
      ? r.reason as ScoreRefusal
      : 'unavailable'
    return { ok: false, reason }
  }
  const out: ScoreSubmitResult = { ok: true }
  if (r.queued === true) out.queued = true
  if (typeof r.improved === 'boolean') out.improved = r.improved
  const best = num(r.best)
  if (best !== null) out.best = best
  const weekBest = num(r.weekBest)
  if (weekBest !== null) out.weekBest = weekBest
  if ('rank' in r) out.rank = num(r.rank)
  const total = num(r.total)
  if (total !== null) out.total = total
  return out
}

interface InAppWebViewBridge {
  callHandler?: (name: string, ...args: unknown[]) => unknown
}

/** The app's handler, when this page runs inside the app's WebView; null in a
 *  browser. Resolves null when the app predates the handler. */
export function mobileScoresTransport(
  win: unknown = globalThis
): ((req: MobileScoresRequest) => Promise<unknown>) | null {
  const bridge = (win as { flutter_inappwebview?: InAppWebViewBridge } | undefined)?.flutter_inappwebview
  if (!bridge || typeof bridge.callHandler !== 'function') return null
  return async (req) => {
    try {
      const answer = await bridge.callHandler!(MOBILE_SCORES_HANDLER, req)
      return answer ?? null
    } catch {
      return null
    }
  }
}
