// @vitest-environment node
//
// 0174: game leaderboards (ctx.scores). A static scan of the promises the
// migration makes — no client reaches the tables, the submit RPC checks the
// player, the game, the bounds and the rate before it writes, and the reads hide
// blocked players and stay index-backed.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', '0174_game_scores.sql'), 'utf8')

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`)
  if (start < 0) throw new Error(`no ${name} in 0174`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

describe('0174 game scores', () => {
  it('locks both tables behind RLS with no client grant or policy', () => {
    for (const table of ['game_boards', 'game_scores']) {
      expect(sql).toContain(`alter table public.${table} enable row level security;`)
      expect(sql).toContain(`revoke all on table public.${table} from anon, authenticated;`)
    }
    expect(sql).not.toMatch(/create policy/i)
    expect(sql).toMatch(/user_id\s+uuid not null references public\.profiles \(id\) on delete cascade/)
  })

  it('indexes both board orderings', () => {
    expect(sql).toContain('on public.game_scores (game_key, best_score desc, best_at)')
    expect(sql).toContain('on public.game_scores (game_key, week_start, week_best desc, week_best_at)')
  })

  it('checks player, shape, bounds, rate and game before writing', () => {
    const submit = fn('public.submit_game_score')
    const order = [
      "'signed_out'",
      "'unknown_game'",
      "p_score <> trunc(p_score) or p_score < 0",
      "hit_rate_limit('game-score:m:' || v_uid::text, 12, 60000)",
      "hit_rate_limit('game-score:h:' || v_uid::text, 300, 3600000)",
      'private.game_key_playable(v_uid, v_game)',
      'v_score > v_board.max_score',
      'insert into public.game_scores'
    ].map((needle) => {
      const at = submit.indexOf(needle)
      expect(at, needle).toBeGreaterThan(-1)
      return at
    })
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(submit).toContain('security definer')
    expect(submit).toContain("set search_path = ''")
    expect(submit).toContain('greatest(s.best_score, excluded.best_score)')
  })

  it('accepts only a game the player holds or a published lineage', () => {
    const playable = fn('private.game_key_playable')
    expect(playable).toContain('d.user_id = p_uid')
    expect(playable).toContain("d.collection = 'widget'")
    expect(playable).toContain('not d.deleted')
    expect(playable).toContain("d.data -> 'lineage' ->> 'id' = p_game")
    expect(playable).toContain('public.marketplace_assets a where a.lineage_id = p_game')
  })

  it('hides blocks in both directions on every board read', () => {
    const hidden = fn('private.game_hidden_players')
    expect(hidden).toContain('b.blocker_id = p_viewer')
    expect(hidden).toContain('b.blocked_id = p_viewer')
    const board = fn('private.game_board')
    expect(board.match(/not \(s\.user_id = any \(v_hidden\)\)/g)?.length).toBe(3)
    expect(board).toContain('least(greatest(coalesce(p_limit, 10), 1), 50)')
  })

  it('grants submit and me to signed-in players only, the board to anyone', () => {
    expect(sql).toContain('revoke all on function public.submit_game_score(text, numeric) from public, anon;')
    expect(sql).toContain('grant execute on function public.submit_game_score(text, numeric) to authenticated;')
    expect(sql).toContain('grant execute on function public.game_scores_board(text, text, integer) to anon, authenticated;')
    expect(sql).toContain('grant execute on function public.game_scores_me(text, text) to authenticated;')
    for (const name of ['private.game_key_playable(uuid, text)', 'private.game_hidden_players(uuid)', 'private.game_board(uuid, text, text, integer)']) {
      expect(sql).toContain(`revoke all on function ${name} from public;`)
    }
  })

  // The builder's wait games have a world board without any widget behind them: their
  // boards are seeded as builtin, and only a builtin board lets a key through unowned.
  it('opens the five wait games as builtin boards, and only those', () => {
    for (const kind of ['dots', 'simon', 'timing', 'colors', 'dodge']) {
      expect(sql).toMatch(new RegExp(`\\('wait-${kind}', 10000, true\\)`))
    }
    expect(fn('private.game_key_playable')).toContain('b.game_key = p_game and b.builtin')
    expect(fn('public.submit_game_score')).not.toMatch(/builtin\s*=\s*true/)
  })
})
