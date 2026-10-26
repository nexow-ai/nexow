// @vitest-environment node
//
// 0174: a widget attached to a comment. A static scan of the rules that make it
// safe — the artifact is a widget and nothing else, it is sanitized on write by
// the same function a widget post goes through (so no prompt or usage ever
// reaches the table), it cannot be rewritten after insert, and a comment may be
// a widget alone but never empty. Reads and writes keep the comment's existing
// policies: no new grant, no security definer.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', '0175_comment_widgets.sql'), 'utf8')

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`)
  if (start < 0) throw new Error(`no ${name} in 0174`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

function constraint(name: string): string {
  const at = sql.indexOf(`add constraint ${name}`)
  if (at < 0) throw new Error(`no constraint ${name} in 0174`)
  return sql.slice(at, sql.indexOf(';', at))
}

describe('0174 comment widgets', () => {
  it('adds a nullable artifact column to comments', () => {
    expect(sql).toMatch(/alter table public\.profile_post_comments\s+add column if not exists artifact jsonb;/)
  })

  it('lets a comment be a widget alone, but never empty without one', () => {
    const body = constraint('profile_post_comments_body_len')
    expect(body).toContain('char_length(body) <= 1000')
    expect(body).toContain('char_length(body) >= 1 or artifact is not null')
    expect(sql).toContain('drop constraint if exists profile_post_comments_body_len')
  })

  it('accepts widget artifacts only, bounded in size', () => {
    const widget = constraint('profile_post_comments_artifact_widget')
    expect(widget).toContain('artifact is null')
    expect(widget).toContain("artifact ->> 'kind' = 'widget'")
    expect(widget).toContain('octet_length(artifact::text)')
  })

  it('sanitizes on write with the widget-post sanitizer', () => {
    expect(fn('public.tg_sanitize_comment_artifact')).toContain('public.sanitize_widget_artifact(new.artifact)')
    expect(sql).toMatch(
      /create trigger sanitize_comment_artifact\s+before insert or update of artifact on public\.profile_post_comments/
    )
  })

  it('freezes the widget after insert', () => {
    expect(fn('public.tg_freeze_comment_artifact')).toContain('old.artifact is distinct from new.artifact')
    expect(sql).toMatch(/create trigger freeze_comment_artifact\s+before update on public\.profile_post_comments/)
  })

  it('opens no new path around the comment policies', () => {
    expect(sql).not.toMatch(/security definer/i)
    expect(sql).not.toMatch(/^\s*grant\s/im)
    expect(sql).not.toMatch(/create policy/i)
  })
})
