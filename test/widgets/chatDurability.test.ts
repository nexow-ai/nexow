// @vitest-environment node
//
// The rules that keep a widget's build conversation from being destroyed by ordinary
// use. Three separate holes, all of which ended with a thread that had been typed,
// persisted and replicated no longer existing anywhere:
//
//  1. The durable whitelist dropped fields the record's own types promise to keep —
//     attachment metadata (so the chips vanished on reload) and, once threads became
//     multi-author, the author stamp and the send time.
//  2. Archiving deduped by active code and, on a match, RETURNED THE MATCH UNCHANGED —
//     dropping the closing widget's thread moments before its record (the only other
//     copy) was deleted. An entry with the same code but no chat is written after every
//     build, so this fired on the ordinary act of closing any widget that had built once.
//  3. Nothing merged two copies of one thread, so any path holding a stale view could
//     only overwrite.
//
// Pure functions only — no Nuxt, no IndexedDB, no network.

import { describe, it, expect } from 'vitest'
import { mergeChatThreads, plainWidgetChat } from '~/widgets/db/plainChat'
import { applyLibraryHistoryPatch } from '~/widgets/db/libraryMerge'
import { MAX_CHAT_MESSAGES } from '~/widgets/db/prune'
import type { LibraryEntry, WidgetChatMessage, WidgetVersion } from '~/widgets/db'
import type { AssetOrigin } from '~/marketplace/assetTypes'

function msg(id: string, over: Partial<WidgetChatMessage> = {}): WidgetChatMessage {
  return { id, role: 'user', content: `text ${id}`, ...over }
}

function version(id: string, over: Partial<WidgetVersion> = {}): WidgetVersion {
  return { id, prompt: `p ${id}`, code: `code ${id}`, createdAt: 1000, ...over }
}

function origin(assetId: string, rootId: string): AssetOrigin {
  return {
    kind: 'widget',
    assetId,
    rootId,
    version: 1,
    authorUsername: 'ada',
    originAuthorUsername: 'ada',
    installedAt: 10
  }
}

function entry(over: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id: 'entry-1',
    title: 'Chart',
    versions: [version('v1')],
    activeVersionId: 'v1',
    createdAt: 1,
    updatedAt: 1,
    ...over
  }
}

describe('plainWidgetChat — what a stored turn is allowed to keep', () => {
  it('persists the send time, the author stamp and attachment metadata', () => {
    const [stored] = plainWidgetChat([
      msg('m1', {
        at: 1730000000000,
        author: { id: 'user-a', username: 'ada', avatarUrl: 'https://cdn/a.png' },
        attachments: [{ id: 'a1', kind: 'image', name: 'mock.png', mediaType: 'image/png', size: 2048 }]
      })
    ])
    expect(stored!.at).toBe(1730000000000)
    expect(stored!.author).toEqual({ id: 'user-a', username: 'ada', avatarUrl: 'https://cdn/a.png' })
    expect(stored!.attachments).toEqual([
      { id: 'a1', kind: 'image', name: 'mock.png', mediaType: 'image/png', size: 2048 }
    ])
  })

  it('keeps a compaction summary and the prompt size, or the meter and the card are lost', () => {
    const [stored] = plainWidgetChat([
      msg('m1', {
        promptTokens: 84_000,
        summary: { droppedMessages: 12, tokensBefore: 180_000, tokensAfter: 4_000, at: 1730000000000, auto: true }
      })
    ])
    // Without `summary` a folded turn reloads as a plain user message containing a
    // summary — the card explaining where the earlier turns went simply disappears.
    expect(stored!.summary).toEqual({
      droppedMessages: 12, tokensBefore: 180_000, tokensAfter: 4_000, at: 1730000000000, auto: true
    })
    // Without `promptTokens` the context meter has nothing to anchor on after a reload:
    // the leading context block is most of a turn and cannot be rebuilt to redraw a badge.
    expect(stored!.promptTokens).toBe(84_000)
  })

  it('drops a malformed summary rather than rendering an empty fold card', () => {
    const [noCount] = plainWidgetChat([msg('m1', { summary: { tokensBefore: 10 } as never })])
    expect(noCount!.summary).toBeUndefined()
    const [zero] = plainWidgetChat([msg('m2', { promptTokens: 0 })])
    expect(zero!.promptTokens).toBeUndefined()
  })

  it('keeps the app-sent (auto-repair) flag, so the transcript stays honest after reload', () => {
    const [auto, typed] = plainWidgetChat([msg('m1', { auto: true }), msg('m2')])
    expect(auto!.auto).toBe(true)
    expect(typed!.auto).toBeUndefined()
    // A prompt the Copilot sent stays the Copilot's after a reload.
    const [sent] = plainWidgetChat([msg('m3', { via: 'copilot' })])
    expect(sent!.via).toBe('copilot')
  })

  it('keeps a failure\'s detail, so a reload does not turn it back into "check your connection"', () => {
    const [failed, blank] = plainWidgetChat([
      msg('m1', { error: true, retryable: true, errorDetail: 'Request body too large' }),
      msg('m2', { error: true, retryable: true, errorDetail: '   ' })
    ])
    expect(failed!.errorDetail).toBe('Request body too large')
    expect(blank!.errorDetail).toBeUndefined()
  })

  it('still drops in-flight transients and unknown fields', () => {
    const [stored] = plainWidgetChat([
      { ...msg('m1'), pending: true, pendingSince: 5, hacked: 'nope' } as WidgetChatMessage
    ])
    expect(stored!.pending).toBeUndefined()
    expect(stored!.pendingSince).toBeUndefined()
    expect((stored as unknown as Record<string, unknown>).hacked).toBeUndefined()
  })

  it('drops an author stamp that names nobody, rather than storing an empty object', () => {
    const [anon] = plainWidgetChat([msg('m1', { author: { avatarUrl: 'https://cdn/x.png' } })])
    expect(anon!.author).toBeUndefined()
    // Privacy mode / signed out: no account, so no claim about who wrote it.
    const [none] = plainWidgetChat([msg('m2')])
    expect(none!.author).toBeUndefined()
  })

  it('rejects malformed attachments without taking the rest of the turn down', () => {
    const [stored] = plainWidgetChat([
      msg('m1', {
        attachments: [
          { id: 'ok', kind: 'pdf', name: 'spec.pdf', mediaType: 'application/pdf' },
          { id: 'bad-kind', kind: 'video', name: 'clip.mp4', mediaType: 'video/mp4' },
          { kind: 'image', name: 'no-id.png', mediaType: 'image/png' }
        ] as WidgetChatMessage['attachments']
      })
    ])
    expect(stored!.content).toBe('text m1')
    expect(stored!.attachments?.map((a) => a.id)).toEqual(['ok'])
  })
})

describe('mergeChatThreads — two copies of one conversation', () => {
  it('grows a stored thread with the turns only the live copy has', () => {
    const merged = mergeChatThreads([msg('m1'), msg('m2')], [msg('m1'), msg('m2'), msg('m3')])
    expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
  })

  it('never drops a turn the incoming copy has not seen', () => {
    // The stale direction: what is stored is LONGER than what the caller holds.
    const merged = mergeChatThreads([msg('m1'), msg('m2'), msg('m3')], [msg('m1'), msg('m2')])
    expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
  })

  it('takes the fresher content for a turn both copies have', () => {
    const merged = mergeChatThreads(
      [msg('m1', { content: 'streaming…' })],
      [msg('m1', { content: 'done', builtVersion: true, versionId: 'v7' })]
    )
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ content: 'done', builtVersion: true, versionId: 'v7' })
  })

  it('unions divergent tails instead of picking a winner', () => {
    const merged = mergeChatThreads([msg('m1'), msg('m2')], [msg('m1'), msg('m3')])
    expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
  })

  it('is a no-op in each direction when one side is empty', () => {
    expect(mergeChatThreads([], [msg('m1')]).map((m) => m.id)).toEqual(['m1'])
    expect(mergeChatThreads([msg('m1')], []).map((m) => m.id)).toEqual(['m1'])
    expect(mergeChatThreads(undefined, undefined)).toEqual([])
  })

  it('drops the OLDEST when the union exceeds the cap', () => {
    const base = Array.from({ length: MAX_CHAT_MESSAGES }, (_, i) => msg(`b${i}`))
    const merged = mergeChatThreads(base, [msg('newest')], MAX_CHAT_MESSAGES)
    expect(merged).toHaveLength(MAX_CHAT_MESSAGES)
    expect(merged[0]!.id).toBe('b1')
    expect(merged[merged.length - 1]!.id).toBe('newest')
  })

  it('sanitizes both sides, so a merge cannot smuggle a transient into storage', () => {
    const merged = mergeChatThreads(
      [{ ...msg('m1'), pending: true } as WidgetChatMessage],
      [{ ...msg('m2'), pendingSince: 9 } as WidgetChatMessage]
    )
    expect(merged.every((m) => m.pending === undefined && m.pendingSince === undefined)).toBe(true)
  })
})

describe('applyLibraryHistoryPatch — a dedupe must merge, never discard', () => {
  it('folds the closing widget\'s conversation into the entry written after its last build', () => {
    // The exact production shape: refreshLibraryAndPreview files an entry after every
    // build (no chat), then archiveWidget finds it by identical active code.
    const filed = entry({ chat: undefined })
    const merged = applyLibraryHistoryPatch(filed, { chat: [msg('m1'), msg('m2')] })
    expect(merged).not.toBeNull()
    expect(merged!.chat?.map((m) => m.id)).toEqual(['m1', 'm2'])
  })

  it('unions rather than replaces when the entry already holds a thread', () => {
    const merged = applyLibraryHistoryPatch(entry({ chat: [msg('m1')] }), { chat: [msg('m1'), msg('m2')] })
    expect(merged!.chat?.map((m) => m.id)).toEqual(['m1', 'm2'])
  })

  it('never overwrites provenance the entry already carries', () => {
    const filed = entry({
      lineage: { id: 'lin-original', createdAt: 1 },
      origin: origin('asset-original', 'root-1')
    })
    const merged = applyLibraryHistoryPatch(filed, {
      lineage: { id: 'lin-other', createdAt: 2 },
      origin: origin('asset-other', 'root-2'),
      chat: [msg('m1')]
    })
    expect(merged!.lineage!.id).toBe('lin-original')
    expect(merged!.origin!.assetId).toBe('asset-original')
  })

  it('fills in provenance the entry is missing', () => {
    const merged = applyLibraryHistoryPatch(entry(), {
      lineage: { id: 'lin-1', createdAt: 1 },
      ancestry: [{ codeHash: 'h1', createdAt: 1, origin: 'ai', n: 1 }]
    })
    expect(merged!.lineage!.id).toBe('lin-1')
    expect(merged!.ancestry).toHaveLength(1)
  })

  it('adopts a longer version history but is never truncated by a shorter one', () => {
    const filed = entry({ versions: [version('v1'), version('v2')], activeVersionId: 'v2' })
    // A copy carrying MORE of the widget's past.
    const grown = applyLibraryHistoryPatch(filed, {
      versions: [version('v1'), version('v2'), version('v3')],
      activeVersionId: 'v3'
    })
    expect(grown!.versions).toHaveLength(3)
    expect(grown!.activeVersionId).toBe('v3')
    // A copy carrying less must not shrink what is filed.
    const shrunk = applyLibraryHistoryPatch(filed, { versions: [version('v1')], activeVersionId: 'v1' })
    expect(shrunk?.versions ?? filed.versions).toHaveLength(2)
  })

  it('returns null when nothing would change, so no no-op write replicates', () => {
    const filed = entry({ chat: [msg('m1')] })
    expect(applyLibraryHistoryPatch(filed, { chat: [msg('m1')] })).toBeNull()
    expect(applyLibraryHistoryPatch(filed, {})).toBeNull()
  })

  it('touches updatedAt only on a real merge', () => {
    const filed = entry({ updatedAt: 42 })
    const merged = applyLibraryHistoryPatch(filed, { chat: [msg('m1')] })
    expect(merged!.updatedAt).toBeGreaterThan(42)
  })
})

// The CLI transcript — the timeline of what a turn DID — is durable, validated row by
// row, capped, and never published.
describe('plainWidgetChat — the turn timeline', () => {
  const events = [
    { id: 'th', type: 'thinking', text: 'hmm', done: true, ms: 3_200 },
    { id: 't1', type: 'tool', name: 'probe_url', input: { url: 'https://h/x', method: 'GET' }, status: 'done', result: 'HTTP 200 (JSON)\n{}', meta: { status: 200, json: true, bytes: 2 }, ms: 40 },
    { id: 'agent:tu9', type: 'agent', role: 'research', title: 'find tides', status: 'done', count: 2, tokens: 9, ms: 100, summary: 'ENDPOINT: x' },
    { id: 'td', type: 'todo', items: [{ text: 'a', status: 'done' }, { text: 'b', status: 'pending' }] },
    { id: 'u1', type: 'usage', round: 1, agent: 'tu9', usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } },
    { id: 'x1', type: 'text', text: 'Built.', done: true },
    { id: 'i1', type: 'interrupted' },
    { id: 'e1', type: 'error', code: 'ai_unavailable', message: 'down' }
  ] as unknown as NonNullable<WidgetChatMessage['events']>

  it('keeps every well-formed row, through a merge too', () => {
    const [stored] = plainWidgetChat([msg('m1', { role: 'assistant', events })])
    expect(stored!.events).toEqual(events)
    // A merge replaces a turn whole with the incoming copy — the timeline rides with it.
    const merged = mergeChatThreads([msg('m1', { role: 'assistant' })], [msg('m1', { role: 'assistant', events })])
    expect(merged.find((m) => m.id === 'm1')!.events).toEqual(events)
  })

  it('drops malformed rows and unknown kinds without taking the rest down', () => {
    const [stored] = plainWidgetChat([
      msg('m1', {
        role: 'assistant',
        events: [
          { id: 'ok', type: 'text', text: 'fine', done: true },
          { type: 'text', text: 'no id' },
          { id: 'bad-tool', type: 'tool', status: 'done' },
          { id: 'bad-agent', type: 'agent', role: 'wizard', status: 'done' },
          { id: 'future', type: 'hologram' },
          { id: 'bad-usage', type: 'usage', round: 1 },
          { id: 'todo', type: 'todo', items: [{ text: 'a', status: 'done' }, { text: '', status: 'done' }, { text: 'b', status: 'later' }] }
        ] as unknown as NonNullable<WidgetChatMessage['events']>
      })
    ])
    expect(stored!.events).toEqual([
      { id: 'ok', type: 'text', text: 'fine', done: true },
      { id: 'todo', type: 'todo', items: [{ text: 'a', status: 'done' }] }
    ])
    expect(plainWidgetChat([msg('m2', { role: 'assistant', events: [] })])[0]).not.toHaveProperty('events')
  })

  it('re-applies the size caps, so a stored doc never exceeds them', () => {
    const huge = Array.from({ length: 80 }, (_, i) => ({ id: `t${i}`, type: 'tool' as const, name: 'read_file', input: { path: `f${i}.js`, note: 'n'.repeat(1900) }, status: 'done' as const, result: 'r'.repeat(5000) }))
    const [stored] = plainWidgetChat([msg('m1', { role: 'assistant', events: huge })])
    expect(stored!.events).toHaveLength(80)
    expect(JSON.stringify(stored!.events).length).toBeLessThanOrEqual(48_000)
  })

  it('never leaves the device on publish — the artifact projection has no timeline', async () => {
    const { publishableChat } = await import('~/utils/community/widgetArtifact')
    const published = publishableChat([msg('m1', { role: 'assistant', content: 'Built.', events, at: 5 })])
    expect(published).toHaveLength(1)
    expect(JSON.stringify(published)).not.toContain('probe_url')
    expect(published[0]).not.toHaveProperty('events')
  })
})

describe('plot events', () => {
  it('keeps a valid inline chart and drops an unusable one', () => {
    const base: WidgetChatMessage = { id: 'p', role: 'assistant', content: 'Here.' }
    const [kept] = plainWidgetChat([{
      ...base,
      events: [
        { id: 'ok', type: 'plot', spec: { type: 'line', title: 'BTC', series: [{ name: 'close', values: [1, 2] }] } },
        { id: 'bad', type: 'plot', spec: { type: 'pie', series: [] } } as never
      ]
    }])
    expect(kept!.events).toEqual([{ id: 'ok', type: 'plot', spec: { type: 'line', title: 'BTC', series: [{ name: 'close', values: [1, 2] }] } }])
  })
})

// A board that survives a build has to survive being stored: every field below was once
// stripped on write, which flattened a parallel build into a list after the first reload.
describe('plainWidgetChat — a team board survives storage', () => {
  const stored = (events: unknown[]) => plainWidgetChat([{ id: 'm', role: 'assistant', content: 'done', events } as never])[0]!.events!

  it('keeps a build agent and everything the board reads', () => {
    const [lane] = stored([{ id: 'agent:plan~1', type: 'agent', role: 'build', status: 'done', title: 'Chart', team: 'plan', startedAt: 5, files: ['lib/chart.js'], rounds: 3, tokens: 9, ms: 100 }])
    expect(lane).toMatchObject({ role: 'build', team: 'plan', startedAt: 5, files: ['lib/chart.js'], rounds: 3 })
  })

  it('keeps a stopped agent stopped, not done', () => {
    expect(stored([{ id: 'agent:a', type: 'agent', role: 'build', status: 'stopped' }])[0]).toMatchObject({ status: 'stopped' })
  })

  it('keeps a subagent\'s prose attributed, so it never becomes the builder\'s reply', () => {
    const [text] = stored([{ id: 't', type: 'text', text: 'report', done: true, agent: 'plan~1', at: 7 }])
    expect(text).toMatchObject({ agent: 'plan~1', at: 7 })
  })

  it('keeps the acknowledgement marked as one', () => {
    expect(stored([{ id: 'a', type: 'text', text: 'On it.', done: true, ack: true }])[0]).toMatchObject({ ack: true })
  })

  it('keeps what folds a run_agents row into its board, and each row\'s time', () => {
    const [row] = stored([{ id: 'r', type: 'tool', name: 'run_agents', status: 'done', spawns: 'tu1' }])
    expect(row).toMatchObject({ spawns: 'tu1' })
    expect(stored([{ id: 'r', type: 'tool', name: 'write_file', status: 'done', agent: 'a', at: 9 }])[0]).toMatchObject({ at: 9 })
    expect(stored([{ id: 'r', type: 'thinking', text: 'x', agent: 'a', at: 8 }])[0]).toMatchObject({ at: 8 })
  })

  it('keeps the plan and the slice notes', () => {
    const plan = { id: 'plan:plan', type: 'plan', team: 'plan', title: 'Desk', at: 3, agents: [{ id: 'plan~1', title: 'A', files: ['a.js'] }] }
    expect(stored([plan])[0]).toEqual(plan)
    expect(stored([{ id: 's', type: 'slice', n: 2, reason: 'time' }])[0]).toEqual({ id: 's', type: 'slice', n: 2, reason: 'time' })
  })

  it('never stores what an agent was writing at the moment it was saved', () => {
    const [lane] = stored([{ id: 'agent:a', type: 'agent', role: 'build', status: 'working', live: { path: 'a.js', line: 'x', lines: 2 } }])
    expect(lane).not.toHaveProperty('live')
  })
})
