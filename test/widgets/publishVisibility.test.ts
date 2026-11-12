// @vitest-environment node
//
// The AUTHOR-SIDE publish boundary: what actually leaves the device for each of the
// three shapes a widget can be handed over in (see WidgetPublishVisibility), and
// whether a published conversation still names the people in it.
//
// This is one of two locks on the same door. sanitize_widget_artifact re-applies the
// same rules server-side over whatever arrives — that one is a guarantee to READERS
// about what a payload can contain. This one is a promise to the AUTHOR that what they
// did not tick never left their machine in the first place, and sending everything and
// trusting the server to forget it is not the same promise.

import { describe, it, expect } from 'vitest'
import {
  chatFromArtifact,
  publishWidgetArtifact,
  publishableChat
} from '~/utils/community/widgetArtifact'
import type { WidgetChatMessage, WidgetVersion } from '~/widgets/db'
import type { WidgetArtifact } from '~/types/profileFeed'

function version(id: string, over: Partial<WidgetVersion> = {}): WidgetVersion {
  return { id, prompt: `prompt for ${id}`, code: `render(${id})`, createdAt: 1000, ...over }
}

function msg(id: string, over: Partial<WidgetChatMessage> = {}): WidgetChatMessage {
  return { id, role: 'user', content: `said ${id}`, ...over }
}

const ADA = { id: 'user-ada', username: 'ada', avatarUrl: 'https://cdn.test/ada.png' }
const LIN = { id: 'user-lin', username: 'lin', avatarUrl: 'https://cdn.test/lin.png' }

function widget(over: Record<string, unknown> = {}) {
  return {
    kind: 'widget' as const,
    title: 'BTC chart',
    versions: [version('v1'), version('v2'), version('v3')],
    activeVersionId: 'v3',
    chat: [
      msg('m1', { author: ADA, at: 100 }),
      msg('m2', { role: 'assistant', author: ADA, at: 200, versionId: 'v1', builtVersion: true }),
      msg('m3', { author: LIN, at: 300 })
    ],
    ...over
  }
}

describe('publishWidgetArtifact — the three shapes', () => {
  it('public: every version AND the conversation, prompts included', () => {
    const out = publishWidgetArtifact(widget(), { versions: 'all', chat: true })!
    expect(out.versions).toHaveLength(3)
    expect(out.chat).toHaveLength(3)
    // The prompt IS what the author typed, so it travels with the conversation.
    expect(out.versions.every((v) => v.prompt !== '')).toBe(true)
    expect(out.scope).toMatchObject({ versions: 'all', chat: true })
  })

  it('source: the code, none of the words', () => {
    const out = publishWidgetArtifact(widget(), { versions: 'all', chat: false })!
    expect(out.versions).toHaveLength(3)
    expect(out.chat).toBeUndefined()
    expect(out.versions.every((v) => v.prompt === '')).toBe(true)
  })

  it('compiled: exactly one version, no prompt, no conversation', () => {
    const out = publishWidgetArtifact(widget(), { versions: 'latest', chat: false, compiled: true })!
    expect(out.versions).toHaveLength(1)
    expect(out.versions[0]!.id).toBe('v3')
    expect(out.versions[0]!.prompt).toBe('')
    expect(out.chat).toBeUndefined()
    expect(out.scope).toMatchObject({ versions: 'latest', chat: false, compiled: true })
  })

  it('compiled OVERRIDES a contradictory scope rather than honouring it', () => {
    // A caller assembling {compiled, versions:'all', chat:true} must not be able to
    // publish the source rail and the transcript the compiled choice just refused.
    const out = publishWidgetArtifact(widget(), { versions: 'all', chat: true, compiled: true })!
    expect(out.versions).toHaveLength(1)
    expect(out.versions[0]!.prompt).toBe('')
    expect(out.chat).toBeUndefined()
    // And the ECHOED scope is the effective one, so no reader is told otherwise.
    expect(out.scope).toEqual({ versions: 'latest', chat: false, compiled: true })
  })

  it('keeps lineage and commit history under every shape — credit is not source', () => {
    const lineage = { id: 'lin-1', createdAt: 1 }
    const history = [{ codeHash: 'h1', createdAt: 1, origin: 'ai' as const, n: 1 }]
    for (const scope of [
      { versions: 'all' as const, chat: true },
      { versions: 'all' as const, chat: false },
      { versions: 'latest' as const, chat: false, compiled: true }
    ]) {
      const out = publishWidgetArtifact(widget({ lineage, history }), scope)!
      expect(out.lineage).toBeDefined()
      // The inherited commit plus every version sent: three distinct commits when the
      // whole rail travels (they used to collapse into one — same timestamp, no hash —
      // because history deduped by code hash), the one head when compiled. Never fewer
      // than the three versions the widget has.
      expect(out.versionCount).toBe('compiled' in scope ? 3 : 4)
    }
  })

  it('still reports the true commit count when only one version travels', () => {
    const out = publishWidgetArtifact(widget(), { versions: 'latest', chat: false, compiled: true })!
    expect(out.versionCount).toBe(3)
  })

  it('publishes nothing for a widget with no runnable version', () => {
    expect(publishWidgetArtifact(widget({ versions: [], activeVersionId: null }))).toBeNull()
  })

  it('defaults to the narrow boundary when no scope is given', () => {
    const out = publishWidgetArtifact(widget())!
    expect(out.versions).toHaveLength(1)
    expect(out.chat).toBeUndefined()
  })
})

describe('publishableChat — who said it', () => {
  it('carries each turn\'s author, so a multi-author thread stays attributable', () => {
    const out = publishableChat(widget().chat)
    expect(out).toHaveLength(3)
    expect(out[0]).toMatchObject({ authorId: 'user-ada', authorUsername: 'ada', authorAvatarUrl: ADA.avatarUrl })
    expect(out[2]).toMatchObject({ authorId: 'user-lin', authorUsername: 'lin' })
  })

  it('dates every turn from its send time, not only the ones that built something', () => {
    const out = publishableChat([msg('m1', { at: 100 }), msg('m2', { at: 200, builtAt: 999 })])
    expect(out.map((m) => m.at)).toEqual([100, 200])
  })

  it('omits attribution entirely for turns typed with no account', () => {
    const [only] = publishableChat([msg('m1')])
    expect(only!.authorId).toBeUndefined()
    expect(only!.authorUsername).toBeUndefined()
  })

  it('drops a turn that was still streaming — half a sentence, published forever', () => {
    expect(publishableChat([msg('m1', { pending: true }), msg('m2')])).toHaveLength(1)
  })
})

describe('chatFromArtifact — what an installed copy shows', () => {
  it('restores the authors so a remix still credits the original creators', () => {
    const published = publishWidgetArtifact(widget(), { versions: 'all', chat: true })!
    const restored = chatFromArtifact(published as WidgetArtifact)
    expect(restored.map((m) => m.author?.username)).toEqual(['ada', 'ada', 'lin'])
    expect(restored[0]!.author?.avatarUrl).toBe(ADA.avatarUrl)
  })

  it('restores the send time as a send time, not as a build time', () => {
    const published = publishWidgetArtifact(widget(), { versions: 'all', chat: true })!
    const restored = chatFromArtifact(published as WidgetArtifact)
    expect(restored[0]!.at).toBe(100)
    // A turn that produced nothing must not look like a build.
    expect(restored[0]!.builtVersion).toBeUndefined()
    expect(restored[1]!.builtVersion).toBe(true)
  })

  it('mints fresh local ids, so installing the same widget twice cannot collide', () => {
    const published = publishWidgetArtifact(widget(), { versions: 'all', chat: true })!
    const a = chatFromArtifact(published as WidgetArtifact)
    const b = chatFromArtifact(published as WidgetArtifact)
    expect(new Set([...a, ...b].map((m) => m.id)).size).toBe(a.length + b.length)
  })

  it('produces nothing for a compiled payload, which carries no conversation', () => {
    const published = publishWidgetArtifact(widget(), { versions: 'latest', chat: false, compiled: true })!
    expect(chatFromArtifact(published as WidgetArtifact)).toEqual([])
  })
})
