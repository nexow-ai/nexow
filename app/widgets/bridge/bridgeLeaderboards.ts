// ctx.usage and ctx.scores — the two cross-player channels a widget reaches through
// the bridge: a published widget's usage leaderboard (keyed by its lineage) and a
// mini-game's world score board. useWidgetBridge merges `handlers` into its map.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { useAuth } from '~/composables/account/useAuth'
import { getWidgetRecord } from '~/widgets/db'
import {
  emptyBoard,
  gameKeyFor,
  isGameKey,
  mobileScoresTransport,
  normalizeLimit,
  normalizePeriod,
  normalizeScore,
  parseBoard,
  parseSubmit,
  type ScoreBoard,
  type ScoreSubmitResult
} from '~/widgets/scores'
import type { BridgeContext, BridgeHandlers } from '~/widgets/bridge/helpers'

export function createBridgeLeaderboards(ctx: BridgeContext, deps: {
  supabase: SupabaseClient<Database>
  auth: ReturnType<typeof useAuth>
  /** The widget's published lineage id (shared with ctx.api). */
  resolveOwnLineage: () => Promise<string | null>
}) {
  const { supabase, auth, resolveOwnLineage } = deps

  /** The board ctx.scores reads and writes: the host's key, else the lineage,
   *  else (a record that predates lineage) the widget's own id. A preview mount
   *  with a synthetic widgetId and no lineage has no board. */
  async function resolveScoresGame(): Promise<string | null> {
    const pinned = ctx.opts.scoresGameKey?.()
    if (isGameKey(pinned)) return pinned
    const injected = ctx.opts.lineageId?.()
    if (isGameKey(injected)) return injected
    try {
      const record = await getWidgetRecord(ctx.opts.widgetId())
      return record ? gameKeyFor(record.lineage?.id, ctx.opts.widgetId()) : null
    } catch {
      return null
    }
  }

  const handlers: Pick<BridgeHandlers, 'usage:request' | 'scores:request'> = {
    'usage:request'(m) {
      // ctx.usage — cross-player data for a PUBLISHED widget (the leaderboard
      // channel). Resolved against the widget's LINEAGE id, not its per-canvas
      // widgetId, so every install of the same widget shares one dataset (see
      // app/widgets/lineage.ts). The RPCs re-verify the lineage is actually
      // published server-side; the lookup here just short-circuits the common
      // "not a published widget" case without a round trip.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      Promise.resolve()
        .then(async (): Promise<unknown> => {
          const lineageId = await resolveOwnLineage()
          if (!lineageId) return method === 'list' ? [] : false

          if (method === 'record') {
            const raw = m.params && typeof m.params === 'object' ? m.params : {}
            let payload: Record<string, unknown>
            try {
              payload = JSON.parse(JSON.stringify(raw))
            } catch {
              throw new Error('ctx.usage.record: data must be JSON-serializable')
            }
            const { data: ok, error } = await supabase.rpc('record_widget_usage', {
              p_lineage_id: lineageId,
              p_data: payload as unknown as Json
            })
            if (error) throw new Error(error.message)
            return !!ok
          }

          if (method === 'list') {
            const params = m.params as { limit?: unknown } | undefined
            const limit = typeof params?.limit === 'number' ? params.limit : undefined
            const { data: rows, error } = await supabase.rpc('widget_usage_list', {
              p_lineage_id: lineageId,
              p_limit: limit
            })
            if (error) throw new Error(error.message)
            return (rows ?? []).map((r) => ({
              userId: r.user_id,
              username: r.username,
              name: r.display_name,
              avatarUrl: r.avatar_url,
              data: (r.data ?? {}) as Record<string, unknown>,
              updatedAt: new Date(r.updated_at).getTime()
            }))
          }

          throw new Error(`ctx.usage: unknown method '${method}'`)
        })
        .then((result) => ctx.post({ type: 'usage:response', reqId, result }))
        .catch((err) => ctx.post({ type: 'usage:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'scores:request'(m) {
      // ctx.scores — a mini-game's world leaderboard (0174, ~/widgets/scores).
      // Every expected state resolves (ok:false / available:false), never
      // rejects: a game must keep running when the board cannot be reached.
      // Inside the app's WebView there is no cookie session, so the request goes
      // to the app, which calls the same RPCs with its own session and queues
      // offline scores; in a browser it is a plain RPC.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
      const period = normalizePeriod(params.period)
      Promise.resolve()
        .then(async (): Promise<ScoreSubmitResult | ScoreBoard> => {
          if (method !== 'submit' && method !== 'board') throw new Error(`ctx.scores: unknown method '${method}'`)
          const game = await resolveScoresGame()
          if (method === 'submit') {
            const score = normalizeScore(params.score)
            if (score === null) return { ok: false, reason: 'invalid' }
            if (!game) return { ok: false, reason: 'unavailable' }
            const app = mobileScoresTransport()
            if (app) return parseSubmit(await app({ method: 'submit', game, score }))
            if (!auth.isAuthenticated.value) return { ok: false, reason: 'signed_out' }
            const { data, error } = await supabase.rpc('submit_game_score', { p_game: game, p_score: score })
            if (error) return { ok: false, reason: 'unavailable' }
            return parseSubmit(data)
          }
          if (!game) return emptyBoard(period)
          const limit = normalizeLimit(params.limit)
          const app = mobileScoresTransport()
          if (app) {
            const raw = await app({ method: 'board', game, period, limit })
            if (!raw) return emptyBoard(period)
            const viewer = (raw as { viewer?: unknown }).viewer
            return parseBoard(raw, typeof viewer === 'string' ? viewer : null, period)
          }
          const { data, error } = await supabase.rpc('game_scores_board', { p_game: game, p_period: period, p_limit: limit })
          if (error) return emptyBoard(period)
          return parseBoard(data, auth.isAuthenticated.value ? auth.userId.value ?? null : null, period)
        })
        .then((result) => ctx.post({ type: 'scores:response', reqId, result }))
        .catch((err) => ctx.post({ type: 'scores:response', reqId, error: String((err as Error)?.message ?? err) }))
    }
  }

  return { handlers }
}
