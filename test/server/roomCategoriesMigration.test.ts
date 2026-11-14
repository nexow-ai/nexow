// @vitest-environment node
//
// Room categories live twice — as the CHECK on chat_rooms (0210) and as ROOM_CATEGORIES in
// app/community/roomCategories.ts — and must agree: a category the client offers but the
// database refuses fails room creation, and one only the database knows never shows.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ROOM_CATEGORIES, ROOM_CATEGORY_ICONS } from '~/community/roomCategories'

const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', '0210_chat_room_access.sql'), 'utf8')

describe('room categories', () => {
  it('match the database CHECK exactly', () => {
    const check = sql.slice(sql.indexOf('add constraint chat_rooms_category_check'))
    const list = check.slice(check.indexOf('category in ('), check.indexOf('));'))
    const slugs = [...list.matchAll(/'([a-z]+)'/g)].map((m) => m[1])
    expect(slugs).toEqual([...ROOM_CATEGORIES])
  })

  it('each have an icon', () => {
    expect(Object.keys(ROOM_CATEGORY_ICONS).sort()).toEqual([...ROOM_CATEGORIES].sort())
  })
})
