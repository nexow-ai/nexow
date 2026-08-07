// Presence normalization and the four-state machine.
//
// `now` is a parameter rather than a clock, so these are plain assertions with no
// fake timers. The cases that matter are the defaults: a peer on an older build,
// or a payload someone hand-crafted onto the channel, must degrade into a
// renderable person instead of putting `undefined` into a name chip or NaN into a
// timestamp comparison.

import { describe, expect, it } from 'vitest'
import {
  COLLAB_EDITING_MS,
  COLLAB_IDLE_MS,
  presenceState,
  sortPresence,
  toPresence,
  type CollabPresence
} from '~/collab/presence'
import { CURSOR_COLORS, hashColor } from '~/utils/liveCursor'

const NOW = 1_700_000_000_000

function person(over: Partial<CollabPresence> = {}): CollabPresence {
  return {
    id: 'u1',
    username: 'ada',
    name: 'Ada',
    avatar: null,
    color: '#f97316',
    role: 'editor',
    here: true,
    actedAt: 0,
    seenAt: NOW,
    ...over
  }
}

describe('toPresence', () => {
  it('rejects a payload with no id — that is noise, not a person', () => {
    expect(toPresence(null)).toBeNull()
    expect(toPresence(undefined)).toBeNull()
    expect(toPresence({})).toBeNull()
    expect(toPresence({ id: '' })).toBeNull()
    expect(toPresence({ id: 42 })).toBeNull()
  })

  it('falls back display name → username → a word, never the raw id', () => {
    expect(toPresence({ id: 'u1', name: 'Ada L', username: 'ada' })?.name).toBe('Ada L')
    expect(toPresence({ id: 'u1', username: 'ada' })?.name).toBe('ada')
    // A hex id in a cursor chip reads as a bug, so it is never the fallback.
    expect(toPresence({ id: 'a3f9c2' })?.name).toBe('Someone')
    expect(toPresence({ id: 'a3f9c2' })?.name).not.toContain('a3f9c2')
  })

  it('colours a person from their id, from the shared palette', () => {
    const p = toPresence({ id: 'u1' })!
    expect(p.color).toBe(hashColor('u1'))
    expect(CURSOR_COLORS).toContain(p.color)
  })

  it('defaults an unknown role to viewer, never to editor', () => {
    // Failing open here would hand write access to anyone whose payload was
    // malformed or came from a build that spells roles differently.
    expect(toPresence({ id: 'u1', role: 'admin' })?.role).toBe('viewer')
    expect(toPresence({ id: 'u1' })?.role).toBe('viewer')
    expect(toPresence({ id: 'u1', role: 'editor' })?.role).toBe('editor')
  })

  it('treats a missing `here` as present, and only an explicit false as away', () => {
    expect(toPresence({ id: 'u1' })?.here).toBe(true)
    expect(toPresence({ id: 'u1', here: false })?.here).toBe(false)
  })

  it('launders non-numeric timestamps to 0 rather than NaN', () => {
    const p = toPresence({ id: 'u1', actedAt: 'soon', seenAt: null })!
    expect(p.actedAt).toBe(0)
    expect(p.seenAt).toBe(0)
  })
})

describe('presenceState', () => {
  it('reports away whenever they are not looking at this screen', () => {
    // Away beats everything: someone who just typed and then backgrounded the tab
    // is away, not editing.
    expect(presenceState(person({ here: false, actedAt: NOW }), NOW)).toBe('away')
  })

  it('reports editing for a short window after a canvas-changing action', () => {
    expect(presenceState(person({ actedAt: NOW - 1_000 }), NOW)).toBe('editing')
    expect(presenceState(person({ actedAt: NOW - COLLAB_EDITING_MS + 1 }), NOW)).toBe('editing')
    expect(presenceState(person({ actedAt: NOW - COLLAB_EDITING_MS }), NOW)).toBe('viewing')
  })

  it('reports idle only after a long quiet stretch', () => {
    expect(presenceState(person({ seenAt: NOW - COLLAB_IDLE_MS - 1 }), NOW)).toBe('idle')
    expect(presenceState(person({ seenAt: NOW - COLLAB_IDLE_MS }), NOW)).toBe('viewing')
  })

  it('treats a fresh joiner as viewing, not idle', () => {
    // seenAt 0 means "joined, hasn't moved yet". Greeting everyone with an amber
    // idle dot the moment they arrive would be exactly backwards.
    expect(presenceState(person({ seenAt: 0, actedAt: 0 }), NOW)).toBe('viewing')
  })
})

describe('sortPresence', () => {
  it('puts the owner first and is otherwise stable by id', () => {
    const list = [
      person({ id: 'c', role: 'editor' }),
      person({ id: 'a', role: 'viewer' }),
      person({ id: 'b', role: 'owner' })
    ]
    expect(sortPresence(list).map((p) => p.id)).toEqual(['b', 'a', 'c'])
  })

  it('does not reorder when activity changes', () => {
    // A stack that reshuffles as people move their mice is unreadable, and with
    // `max` truncation faces would pop in and out of the "+N" bucket constantly.
    const quiet = [person({ id: 'a', actedAt: 0 }), person({ id: 'b', actedAt: 0 })]
    const busy = [person({ id: 'a', actedAt: 0 }), person({ id: 'b', actedAt: NOW })]
    expect(sortPresence(busy).map((p) => p.id)).toEqual(sortPresence(quiet).map((p) => p.id))
  })

  it('does not mutate its input', () => {
    const list = [person({ id: 'c' }), person({ id: 'a' })]
    sortPresence(list)
    expect(list.map((p) => p.id)).toEqual(['c', 'a'])
  })
})
