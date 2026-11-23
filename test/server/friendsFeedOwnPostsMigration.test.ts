// @vitest-environment node
//
// 20261122120100: the friends feed lists the viewer's own posts next to their
// friends'. A static scan of the newest community_feed definition keeps that promise
// (and the 0202 signature/grant it must not lose), plus the video poster column the
// clients read off every media row (20261122120000).

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = join(process.cwd(), 'supabase', 'migrations')

function latestCommunityFeed(): { file: string, body: string, source: string } {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().reverse()
  for (const file of files) {
    const source = readFileSync(join(DIR, file), 'utf8')
    const match = /create (?:or replace )?function public\.community_feed\(/.exec(source)
    if (match) return { file, body: source.slice(match.index, source.indexOf('$$;', match.index)), source }
  }
  throw new Error('public.community_feed is defined nowhere')
}

describe('community_feed friends scope', () => {
  const { file, body, source } = latestCommunityFeed()

  it('lets the viewer\'s own posts through the friends scope', () => {
    const friends = body.slice(body.indexOf("p_mode is distinct from 'friends'"))
    expect(friends).toMatch(/^p_mode is distinct from 'friends'[\s\S]*?or p\.profile_id = \(select auth\.uid\(\)\)/)
    expect(friends).toContain('public.profile_friends')
  })

  it('keeps one created_at order for everything, own posts included', () => {
    expect(body).toMatch(/order by p\.created_at desc/)
  })

  it('keeps the 8-argument signature and its grant', () => {
    expect(body).toContain('p_category   text default null')
    expect(source).toContain('grant execute on function public.community_feed(text, timestamptz, integer, text, text, text, text, text)')
    expect(file >= '20261122120100').toBe(true)
  })

  it('still serialises whole media rows, so poster_url rides along', () => {
    expect(body).toContain('jsonb_agg(to_jsonb(m) order by m.position)')
  })
})

describe('profile_post_media.poster_url', () => {
  const sql = readFileSync(join(DIR, '20261122120000_post_media_video_poster.sql'), 'utf8')
  it('is additive, nullable and video-only', () => {
    expect(sql).toMatch(/add column if not exists poster_url text;/)
    expect(sql).toMatch(/media_type = 'video'/)
    expect(sql).not.toMatch(/not null/)
  })
})
