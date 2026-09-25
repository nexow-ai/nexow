// @vitest-environment node
//
// 0153: the narrow canvas writes the mobile app uses to add a workspace, add a
// screen and move a widget between screens without rewriting the layout blob.
// A static scan, like migrationGrants/migrationRls: the guarantees that make
// these safe to call from a client that does not model the canvas.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '0153_layout_structure_writes.sql'),
  'utf8'
)

function body(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`)
  if (start < 0) throw new Error(`no ${name} in 0153`)
  const end = sql.indexOf('end $$;', start)
  return sql.slice(start, end)
}

const FUNCTIONS = {
  add_workspace_to_layout: '(text, bigint, text)',
  add_screen_to_workspace: '(int, text, bigint, text)',
  move_widget_to_screen: '(text, int, int, int, int, bigint, text)'
} as const

describe('0153 layout structure writes', () => {
  for (const [name, signature] of Object.entries(FUNCTIONS)) {
    it(`${name} runs as the caller and is callable by signed-in users only`, () => {
      const fn = body(name)
      expect(fn).toContain('security invoker')
      expect(fn).toContain('set search_path = public')
      expect(fn).toContain("raise exception 'not authenticated'")
      expect(sql).toContain(`revoke all on function public.${name}${signature} from public;`)
      expect(sql).toContain(`grant execute on function public.${name}${signature} to authenticated;`)
    })

    it(`${name} is a compare-and-set on rev, like push_workspace_layout`, () => {
      const fn = body(name)
      expect(fn).toContain('p_expected_rev > 0 and v_rev <> p_expected_rev')
      expect(fn).toContain('and w.rev = v_rev')
      expect(fn).toContain('rev = w.rev + 1')
    })
  }

  it('creates workspaces and screens in the web\'s own shape and names', () => {
    const ws = body('add_workspace_to_layout')
    expect(ws).toContain("'Workspace ' || (v_count + 1)")
    expect(ws).toContain("'activeDashboardId', v_screen_id")
    expect(ws).toContain("'name', 'Screen 1', 'widgets', '[]'::jsonb")
    expect(body('add_screen_to_workspace')).toContain("'Screen ' || (v_count + 1)")
  })

  it('refuses the moves whose geometry this function does not own', () => {
    const move = body('move_widget_to_screen')
    expect(move).toContain("raise exception 'widget is in a group'")
    expect(move).toContain("raise exception 'screen is locked'")
    expect(move).toContain("nullif(v_from->>'collabId', '') is not null or nullif(v_to->>'collabId', '') is not null")
  })
})
