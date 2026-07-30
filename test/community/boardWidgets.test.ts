// @vitest-environment node
//
// "Open board on dashboard": saved links become canvas widgets. The widget code
// must never frame a third party itself — sandboxed code cannot, and providers
// refuse foreign origins — so every generated widget delegates to
// ctx.embed.media() and keeps a card as the fallback for links with no player.

import { describe, it, expect } from 'vitest'
import { buildBoardScreen, MAX_BOARD_SCREEN_WIDGETS } from '~/community/boardWidgets'
import type { BoardLinkMeta, ProfileBoardItem } from '~/types/boards'

function link(id: string, url: string, meta: Partial<BoardLinkMeta> = {}): ProfileBoardItem {
  return {
    id,
    board_id: 'b1',
    profile_id: 'uid-1',
    kind: 'link',
    url,
    storage_path: null,
    artifact: null,
    meta: { provider: 'web', ...meta },
    post_id: null,
    position: 0,
    span_x: 1,
    span_y: 1,
    created_at: '2026-07-29T00:00:00Z'
  }
}

describe('buildBoardScreen', () => {
  it('delegates playback to the host and never builds an iframe in widget code', () => {
    const [widget] = buildBoardScreen([
      link('i1', 'https://www.tiktok.com/@a/video/7311111111111111111', { title: 'A dance', provider: 'tiktok' })
    ])
    expect(widget!.code).toContain('ctx.embed.media(')
    expect(widget!.code).not.toContain('<iframe')
    expect(widget!.code).not.toContain('document.createElement(\'iframe\')')
    expect(widget!.title).toBe('A dance')
  })

  it('uses the resolved url — a short link has no video id for the player', () => {
    const [widget] = buildBoardScreen([
      link('i1', 'https://vm.tiktok.com/ZMabc/', {
        provider: 'tiktok',
        canonicalUrl: 'https://www.tiktok.com/@a/video/7311111111111111111'
      })
    ])
    expect(widget!.code).toContain('https://www.tiktok.com/@a/video/7311111111111111111')
    expect(widget!.code).not.toContain('vm.tiktok.com')
  })

  it('keeps a card fallback so a dead embed never leaves an empty box', () => {
    const [widget] = buildBoardScreen([
      link('i1', 'https://example.com/an-article', { title: 'An article' })
    ])
    expect(widget!.code).toContain('ctx.mount')
    expect(widget!.code).toContain('CFG.title')
  })

  it('puts playable links first — a screen you can watch beats a screen of cards', () => {
    const specs = buildBoardScreen([
      link('i1', 'https://example.com/article', { title: 'Article' }),
      link('i2', 'https://youtu.be/dQw4w9WgXcQ', { title: 'Video' })
    ])
    expect(specs.map((s) => s.title)).toEqual(['Video', 'Article'])
  })

  it('caps the screen — every player is a live third-party iframe', () => {
    const many = Array.from({ length: MAX_BOARD_SCREEN_WIDGETS + 6 }, (_, i) =>
      link(`i${i}`, `https://youtu.be/vid${i}aaaaa`, { title: `V${i}` })
    )
    expect(buildBoardScreen(many)).toHaveLength(MAX_BOARD_SCREEN_WIDGETS)
  })

  it('ignores non-link board items', () => {
    const widgetItem = { ...link('i1', 'https://youtu.be/dQw4w9WgXcQ'), kind: 'widget', url: null }
    expect(buildBoardScreen([widgetItem as ProfileBoardItem])).toEqual([])
    expect(buildBoardScreen([])).toEqual([])
  })

  it('emits parseable module source', () => {
    const [widget] = buildBoardScreen([link('i1', 'https://youtu.be/dQw4w9WgXcQ', { title: 'V' })])
    expect(() => new Function(`return (async () => {${widget!.code.replace('export async function', 'async function')}})`))
      .not.toThrow()
  })
})
