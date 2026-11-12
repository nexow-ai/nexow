// @vitest-environment node
//
// 0191: the narrow write the mobile app uses to rearrange one screen's phone
// stack (mobileOrder) — the web's swapMobileOrder, server-side. A static scan,
// like layoutStructureWrites: the guarantees that make it safe to call from a
// client that does not model the canvas.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '0191_layout_mobile_order.sql'),
  'utf8'
)
const start = sql.indexOf('create or replace function public.set_screen_mobile_order(')
const fn = sql.slice(start, sql.indexOf('end $$;', start))
const signature = '(int, int, text[], bigint, text)'

describe('0191 set_screen_mobile_order', () => {
  it('runs as the caller and is callable by signed-in users only', () => {
    expect(start).toBeGreaterThan(0)
    expect(fn).toContain('security invoker')
    expect(fn).toContain('set search_path = public')
    expect(fn).toContain("raise exception 'not authenticated'")
    expect(sql).toContain(`revoke all on function public.set_screen_mobile_order${signature} from public;`)
    expect(sql).toContain(`grant execute on function public.set_screen_mobile_order${signature} to authenticated;`)
  })

  it('is a compare-and-set on rev, like push_workspace_layout', () => {
    expect(fn).toContain('p_expected_rev > 0 and v_rev <> p_expected_rev')
    expect(fn).toContain('and w.rev = v_rev')
    expect(fn).toContain('rev = w.rev + 1')
  })

  it('writes mobileOrder and nothing else', () => {
    expect(fn).toContain("jsonb_set(v_layout, v_path || array['mobileOrder'], v_order, true)")
    expect(fn.match(/jsonb_set\(/g)).toHaveLength(1)
  })

  it('keeps only ids of boxes on that screen, each once, in the caller\'s order', () => {
    expect(fn).toContain("wg->>'groupId' is null")
    expect(fn).toContain("v_screen->'groups'")
    expect(fn).toContain("v_screen->'boardElements'")
    expect(fn).toContain('min(o.ord) as first_at')
    expect(fn).toContain('order by first_at')
  })

  it('refuses what the web refuses', () => {
    expect(fn).toContain("raise exception 'screen is locked'")
    expect(fn).toContain("raise exception 'screen is shared live'")
    expect(fn).toContain('cardinality(p_order) > 500')
  })
})
