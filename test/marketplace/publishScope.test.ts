// How much of a widget travels when it is published.
//
// The default has always been one answer — the active version's code, no words — and
// it stays the default. What is new is that the author may choose more: the whole
// version rail, and the conversation that produced it. Every claim below is about a
// disclosure being DELIBERATE, because a publish cannot be taken back:
//
//   * silence means the narrow answer. A payload with no scope — every payload
//     published before the choice existed — must project to exactly what it does
//     today, or an old listing would retroactively publish prompts nobody offered.
//   * the two switches are independent. Someone may want the build history as CODE
//     and none of what they typed to get there.
//   * a prompt and the conversation are ONE disclosure. Publishing the transcript
//     while blanking the prompts, or the reverse, would be a distinction with no
//     difference to the person reading it.
//   * what didn't travel didn't leave. This projection runs author-side, before the
//     upload — the server sanitizer is the second lock on the same door, not the
//     only one.

import { describe, it, expect } from 'vitest'
import {
  DEFAULT_PUBLISH_SCOPE,
  MAX_PUBLISHED_VERSIONS,
  chatFromArtifact,
  publishWidgetArtifact,
  publishableChat
} from '~/utils/community/widgetArtifact'
import type { WidgetArtifact } from '~/types/profileFeed'
import type { WidgetChatMessage } from '~/widgets/db'

const version = (id: string, at: number) => ({
  id,
  prompt: `make it ${id}`,
  code: `export async function render(ctx){ ctx.mount.textContent = '${id}' }`,
  createdAt: at
})

const chat: WidgetChatMessage[] = [
  { id: 'm1', role: 'user', content: 'build me a BTC chart' },
  { id: 'm2', role: 'assistant', content: 'Built it.', versionId: 'v1', builtAt: 10, builtVersion: true },
  { id: 'm3', role: 'user', content: 'make the line green' },
  { id: 'm4', role: 'assistant', content: 'Done.', versionId: 'v2', builtAt: 20 }
]

const widget = (
  over: Partial<Omit<WidgetArtifact, 'chat'>> = {}
): Omit<WidgetArtifact, 'chat'> & { chat?: WidgetChatMessage[] } => ({
  kind: 'widget',
  title: 'BTC chart',
  activeVersionId: 'v3',
  versions: [version('v1', 1), version('v2', 2), version('v3', 3)],
  chat,
  ...over
})

describe('publishing the narrow default', () => {
  it('sends the active version alone, with nothing anyone typed', () => {
    const payload = publishWidgetArtifact(widget())!

    expect(payload.versions).toHaveLength(1)
    expect(payload.versions[0]!.id).toBe('v3')
    expect(payload.versions[0]!.prompt).toBe('')
    expect(payload.chat).toBeUndefined()
    expect(payload.scope).toEqual({ versions: 'latest', chat: false })
  })

  // Silence is the whole backwards-compatibility story: nothing that predates the
  // choice may start publishing more of its author than it did yesterday.
  it('is what an omitted scope means', () => {
    expect(publishWidgetArtifact(widget())).toEqual(
      publishWidgetArtifact(widget(), DEFAULT_PUBLISH_SCOPE)
    )
  })

  it('still reports the true version count, so a card doesn’t claim one commit', () => {
    expect(publishWidgetArtifact(widget())!.versionCount).toBe(3)
  })

  it('refuses a draft — a conversation with no runnable code is nothing to publish', () => {
    expect(publishWidgetArtifact(widget({ versions: [], activeVersionId: null }))).toBeNull()
  })
})

describe('publishing the whole build history', () => {
  it('sends every version, oldest first, ending on the one that runs', () => {
    const payload = publishWidgetArtifact(widget(), { versions: 'all', chat: false })!

    expect(payload.versions.map((v) => v.id)).toEqual(['v1', 'v2', 'v3'])
    expect(payload.activeVersionId).toBe('v3')
  })

  // Code and words are separate choices: the rail is a technical artifact, the
  // prompts are the author's voice.
  it('carries no prompts unless the conversation was chosen too', () => {
    const payload = publishWidgetArtifact(widget(), { versions: 'all', chat: false })!
    expect(payload.versions.every((v) => v.prompt === '')).toBe(true)
    expect(payload.chat).toBeUndefined()
  })

  it('drops versions that never produced code', () => {
    const empty = { id: 'v0', prompt: 'nothing', code: '   ', createdAt: 0 }
    const payload = publishWidgetArtifact(
      widget({ versions: [empty, version('v1', 1), version('v3', 3)] }),
      { versions: 'all', chat: false }
    )!
    expect(payload.versions.map((v) => v.id)).toEqual(['v1', 'v3'])
  })

  // Over the cap it is the OLDEST that go — the recent past is what explains the
  // code someone is about to run — but the head must survive whatever else does.
  it('caps a long rail without ever dropping the version that runs', () => {
    const many = Array.from({ length: MAX_PUBLISHED_VERSIONS + 10 }, (_, i) => version(`v${i}`, i))
    const payload = publishWidgetArtifact(
      widget({ versions: many, activeVersionId: `v${many.length - 1}` }),
      { versions: 'all', chat: false }
    )!

    expect(payload.versions).toHaveLength(MAX_PUBLISHED_VERSIONS)
    expect(payload.versions.at(-1)!.id).toBe(`v${many.length - 1}`)
    expect(payload.versionCount).toBe(many.length)
  })
})

describe('publishing the conversation', () => {
  it('sends the turns and the prompts together — they are one disclosure', () => {
    const payload = publishWidgetArtifact(widget(), { versions: 'latest', chat: true })!

    expect(payload.chat).toHaveLength(4)
    expect(payload.chat![0]).toMatchObject({ role: 'user', content: 'build me a BTC chart' })
    expect(payload.versions[0]!.prompt).toBe('make it v3')
    expect(payload.scope).toEqual({ versions: 'latest', chat: true })
  })

  it('keeps which version a turn produced, so the transcript lines up with the code', () => {
    const payload = publishWidgetArtifact(widget(), { versions: 'all', chat: true })!
    expect(payload.chat!.find((m) => m.versionId === 'v1')).toBeTruthy()
  })

  // Half a sentence, published forever, is nobody's idea of a transcript.
  it('drops a turn that was still streaming', () => {
    const live: WidgetChatMessage[] = [
      ...chat,
      { id: 'm5', role: 'assistant', content: 'Working on', pending: true }
    ]
    expect(publishableChat(live)).toHaveLength(4)
  })

  it('drops empty turns rather than publishing blank bubbles', () => {
    expect(publishableChat([{ id: 'm', role: 'user', content: '   ' }])).toHaveLength(0)
  })

  // The wire shape is a whitelist, so none of this has a route out — but the thing
  // being asserted is the promise, not the mechanism.
  it('never carries attachments, spend, reasoning or diagnostics', () => {
    const rich: WidgetChatMessage[] = [{
      id: 'm',
      role: 'assistant',
      content: 'Built it.',
      thinking: 'the user probably wants candles',
      issues: ['no render export'],
      attachments: [{ id: 'a1', kind: 'text', name: 'positions-2026.csv', mediaType: 'text/csv' }],
      actions: [{ kind: 'connector', detail: 'binance' }],
      turnId: 'turn-1',
      error: true
    }]
    const published = publishableChat(rich)

    expect(Object.keys(published[0]!).sort()).toEqual(['content', 'role'])
  })
})

describe('installing what was published', () => {
  it('rebuilds the thread with local ids, so two installs never collide', () => {
    const payload = publishWidgetArtifact(widget(), { versions: 'latest', chat: true })!
    const a = chatFromArtifact(payload)
    const b = chatFromArtifact(payload)

    expect(a).toHaveLength(4)
    expect(a[0]!.content).toBe('build me a BTC chart')
    expect(a[0]!.id).not.toBe(b[0]!.id)
  })

  it('installs no thread at all when none was published', () => {
    const payload = publishWidgetArtifact(widget())!
    expect(chatFromArtifact(payload)).toHaveLength(0)
  })
})
