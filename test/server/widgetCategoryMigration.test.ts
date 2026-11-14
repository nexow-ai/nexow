// @vitest-environment node
//
// 0202: widget categories are one vocabulary on both sides of the wire. The feed
// filters through public.widget_category() and the client folds through
// normalizeWidgetCategory() — if the two disagree, a chip in the filter rail and the
// card it shows would file the same widget in different places. A static scan of the
// newest migration defining widget_category() keeps them in step, plus the promises
// community_feed has to keep (the old signature dropped, the new one granted).

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WIDGET_CATEGORIES, WIDGET_CATEGORY_ALIASES } from '~/codegen/metaContract'

const DIR = join(process.cwd(), 'supabase', 'migrations')
const FILE = '0202_widget_category_feed.sql'
const sql = readFileSync(join(DIR, FILE), 'utf8')

/** The newest migration that defines public.widget_category, and its body. */
function latestWidgetCategory(): { file: string, body: string } {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().reverse()
  for (const file of files) {
    const source = readFileSync(join(DIR, file), 'utf8')
    const start = source.indexOf('create or replace function public.widget_category(')
    if (start >= 0) return { file, body: source.slice(start, source.indexOf('$$;', start)) }
  }
  throw new Error('public.widget_category is defined nowhere')
}

describe('0202 widget categories', () => {
  const { body } = latestWidgetCategory()

  it('knows exactly the catalogue slugs the client offers', () => {
    const list = body.match(/when v in \(([^)]*)\) then v/)
    expect(list, 'the catalogue slug list').toBeTruthy()
    const slugs = [...list![1]!.matchAll(/'([a-z-]+)'/g)].map((m) => m[1])
    expect(slugs.sort()).toEqual([...WIDGET_CATEGORIES].sort())
  })

  it('folds the same legacy slugs onto the same catalogue slugs as the client', () => {
    const pairs = Object.fromEntries(
      [...body.matchAll(/when v = '([a-z-]+)' then '([a-z]+)'/g)].map((m) => [m[1], m[2]])
    )
    expect(pairs).toEqual({ ...WIDGET_CATEGORY_ALIASES })
  })

  it('falls back to other', () => {
    expect(body).toMatch(/else 'other'/)
  })

  it('replaces community_feed rather than overloading it, and keeps it readable signed-out', () => {
    expect(sql).toMatch(/drop function if exists public\.community_feed\(text, timestamptz, integer, text, text, text, text\);/)
    expect(sql).toMatch(/p_category\s+text default null/)
    expect(sql).toMatch(/grant execute on function public\.community_feed\(text, timestamptz, integer, text, text, text, text, text\)\s+to anon, authenticated;/)
    // The feed is SECURITY INVOKER, so every reader needs the helper (see 0198).
    expect(sql).toMatch(/grant execute on function public\.widget_category\(text\) to anon, authenticated/)
  })

  it('filters a category to widget posts only', () => {
    expect(sql).toMatch(/p\.kind = 'widget' and public\.widget_category\(p\.artifact->>'category'\) = p_category/)
  })
})
