// @vitest-environment node
//
// A bot's commit history: the pure half (hashing, ordering, and which version is running).
//
// The load-bearing assertion here is the LAST one — that a BotVersion is assignable to a
// WidgetVersion. That is not an incidental type coincidence; it is what lets one timeline
// component draw both features' histories, which is what makes a bot's authoring surface
// the same as a widget's rather than a lookalike. A refactor that quietly diverges the two
// shapes would still typecheck everywhere else and only show up as a rail that stopped
// rendering.

import { describe, it, expect } from 'vitest'
import { hashWidgetCode } from '~/widgets/db/codeHash'
import type { WidgetVersion } from '~/widgets/db'
import {
  activeBotVersion,
  botSourceMatchesHash,
  hashBotSource,
  newestFirst,
  MAX_BOT_VERSIONS,
  type BotVersion
} from '~/bots/versions'

const v = (id: string, createdAt: number, over: Partial<BotVersion> = {}): BotVersion => ({
  id,
  prompt: 'p',
  code: '{}\n',
  createdAt,
  ...over
})

describe('hashBotSource', () => {
  it('is the widget hash — one hash means one thing across the app', () => {
    expect(hashBotSource('{"a":1}')).toBe(hashWidgetCode('{"a":1}'))
  })

  it('distinguishes documents that differ', () => {
    expect(hashBotSource('{"a":1}')).not.toBe(hashBotSource('{"a":2}'))
  })
})

describe('botSourceMatchesHash', () => {
  it('accepts a version with no stamp — it predates provenance, it is not tampered', () => {
    expect(botSourceMatchesHash('anything', undefined)).toBe(true)
  })

  it('accepts source that matches its stamp', () => {
    const code = '{"title": "x"}\n'
    expect(botSourceMatchesHash(code, hashBotSource(code))).toBe(true)
  })

  it('rejects source that does not', () => {
    expect(botSourceMatchesHash('{"title": "y"}\n', hashBotSource('{"title": "x"}\n'))).toBe(false)
  })
})

describe('newestFirst', () => {
  it('orders by commit time, newest first', () => {
    const list = [v('a', 1), v('c', 3), v('b', 2)]
    expect(newestFirst(list).map((x) => x.id)).toEqual(['c', 'b', 'a'])
  })

  it('does not mutate its input', () => {
    const list = [v('a', 1), v('c', 3)]
    newestFirst(list)
    expect(list.map((x) => x.id)).toEqual(['a', 'c'])
  })
})

describe('activeBotVersion', () => {
  it('is null before the first commit', () => {
    expect(activeBotVersion([], null)).toBeNull()
  })

  it('finds the version the pointer names', () => {
    const list = [v('a', 1), v('b', 2)]
    expect(activeBotVersion(list, 'a')?.id).toBe('a')
  })

  it('falls back to the newest when the pointer names a version that is gone', () => {
    // A row whose active_version outlived its version — pruned here, or deleted on another
    // device. It must still render something TRUE, and "the latest" is the only defensible
    // answer; returning null would blank the editor for a bot that is happily running.
    const list = [v('a', 1), v('b', 2)]
    expect(activeBotVersion(list, 'ghost')?.id).toBe('b')
  })

  it('falls back to the newest when there is no pointer at all', () => {
    const list = [v('a', 1), v('b', 2)]
    expect(activeBotVersion(list, null)?.id).toBe('b')
  })
})

describe('MAX_BOT_VERSIONS', () => {
  it('bounds one bot\'s history', () => {
    expect(MAX_BOT_VERSIONS).toBeGreaterThan(0)
    expect(Number.isInteger(MAX_BOT_VERSIONS)).toBe(true)
  })
})

describe('shape compatibility with WidgetVersion', () => {
  it('a BotVersion IS a WidgetVersion, so the shared version rail can draw it', () => {
    const bot: BotVersion = v('a', 1, {
      parentId: 'p',
      usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
      provenance: { origin: 'ai', authorUsername: 'q', model: 'claude', mode: 'platform', codeHash: 'abc' }
    })
    // The assignment is the assertion: if the shapes drift this line stops compiling, and
    // the rail would have silently stopped accepting a bot's history.
    const asWidget: WidgetVersion = bot
    expect(asWidget.id).toBe('a')
    expect(asWidget.provenance?.origin).toBe('ai')
  })
})
