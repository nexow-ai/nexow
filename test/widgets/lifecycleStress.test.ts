// @vitest-environment node
//
// THE WHOLE LIFE OF A WIDGET, under load and under interleaving.
//
// Every stage of this has its own focused tests. What this file asks is different and
// harder: does the chain hold END TO END when the stages meet each other, and when the
// volumes stop being three of everything?
//
//   build → re-version → archive → publish → install → chat → fork → republish
//
// Two properties are load-bearing throughout, and each has already been broken once by
// a change that looked local and correct:
//
//   NOTHING IS EVER LOST. Not a chat turn to a concurrent write from another device,
//   not a conversation to an archive that deduped onto an existing entry, not a
//   contributor to a history that got pruned.
//
//   NOTHING IS EVER LAUNDERED. A copy carries the lineage it came from, an installed
//   widget still names everyone who built it, and a compiled listing hands over one
//   version with no source rail and no words — whatever the caller asks for.
//
// Cloud mode throughout, because that is the signed-in default and the backend where
// concurrency is real (per-doc last-writer-wins rather than a transaction).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { __resetCloudDb } from '~/sync/cloudDb'
import {
  addVersion,
  createWidgetRecord,
  deleteWidgetRecord,
  getLibrary,
  getWidgetRecord,
  mergeLibraryEntryHistory,
  saveToLibrary,
  setActiveVersion,
  setWidgetChat,
  type WidgetChatMessage
} from '~/widgets/db'
import { MAX_CHAT_MESSAGES } from '~/widgets/db/prune'
import { chatFromArtifact, libraryInputFromArtifact, publishWidgetArtifact } from '~/utils/community/widgetArtifact'
import { copiedLineage, newLineage } from '~/widgets/lineage'
import type { WidgetArtifact } from '~/types/profileFeed'

const user = ref<{ sub?: string; id?: string } | null>(null)
const BASE_MS = new Date('2026-08-02T12:00:00.000Z').getTime()
let now = BASE_MS

function tick(ms = 1): void {
  now += ms
  vi.setSystemTime(now)
}

const ADA = { id: 'user-ada', username: 'ada', avatarUrl: 'https://cdn.test/ada.png' }
const LIN = { id: 'user-lin', username: 'lin', avatarUrl: 'https://cdn.test/lin.png' }

function msg(id: string, over: Partial<WidgetChatMessage> = {}): WidgetChatMessage {
  return { id, role: 'user', content: `said ${id}`, author: ADA, at: now, ...over }
}

async function threadOf(widgetId: string): Promise<string[]> {
  return ((await getWidgetRecord(widgetId))?.chat ?? []).map((m) => m.id)
}

beforeEach(() => {
  vi.useFakeTimers()
  now = BASE_MS
  vi.setSystemTime(now)
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  user.value = { sub: 'lifecycle-user' }
  setSyncSession(null as unknown as SupabaseClient, user)
  setStorageMode('cloud')
})

afterEach(() => {
  setStorageMode('local')
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------------
// Volume
// ---------------------------------------------------------------------------------

describe('a heavily iterated widget', () => {
  it('keeps 200 turns and 60 commits without losing either', async () => {
    const thread: WidgetChatMessage[] = []
    let parentId: string | undefined
    for (let i = 0; i < 60; i++) {
      tick()
      thread.push(msg(`u${i}`))
      const version = await addVersion('w-big', { prompt: `p${i}`, code: `code ${i}`, parentId })
      parentId = version.id
      thread.push(msg(`a${i}`, { role: 'assistant', versionId: version.id, builtVersion: true }))
      await setWidgetChat('w-big', thread)
    }
    // …plus a long tail of clarifying turns that built nothing.
    for (let i = 0; i < 80; i++) {
      tick()
      thread.push(msg(`q${i}`))
      await setWidgetChat('w-big', thread)
    }

    const rec = await getWidgetRecord('w-big')
    // Versions are per-doc in cloud mode, so history is append-only and uncapped: the
    // genesis commit — the one carrying origin provenance — is still there.
    expect(rec!.versions).toHaveLength(60)
    expect(rec!.versions[0]!.prompt).toBe('p0')
    expect(rec!.activeVersionId).toBe(rec!.versions[59]!.id)
    // The thread is exactly what was typed, in the order it was typed.
    expect(rec!.chat).toHaveLength(200)
    expect(rec!.chat!.map((m) => m.id)).toEqual(thread.map((m) => m.id))
  })

  it('drops only the OLDEST turns when the thread passes its cap', async () => {
    const thread = Array.from({ length: MAX_CHAT_MESSAGES + 40 }, (_, i) => msg(`m${i}`))
    await setWidgetChat('w-cap', thread)
    const stored = await threadOf('w-cap')
    expect(stored).toHaveLength(MAX_CHAT_MESSAGES)
    expect(stored[0]).toBe('m40')
    expect(stored[stored.length - 1]).toBe(`m${MAX_CHAT_MESSAGES + 39}`)
  })
})

// ---------------------------------------------------------------------------------
// Interleaving
// ---------------------------------------------------------------------------------

describe('two devices building the same widget at once', () => {
  it('loses nothing across many interleaved appends', async () => {
    // Both start from the same three turns.
    const base = [msg('m0'), msg('m1'), msg('m2')]
    await setWidgetChat('w-race', base)

    // Then they diverge: each appends its own turns to ITS OWN stale view, never
    // seeing the other's. This is the shape that made devices delete each other's
    // work before per-message docs, and mis-order it before seq stopped being an
    // array index.
    const deviceA = [...base]
    const deviceB = [...base]
    for (let i = 0; i < 25; i++) {
      tick()
      deviceA.push(msg(`a${i}`))
      await setWidgetChat('w-race', deviceA)
      tick()
      deviceB.push(msg(`b${i}`))
      await setWidgetChat('w-race', deviceB)
    }

    const stored = await threadOf('w-race')
    // Every turn from both devices survived, once.
    expect(stored).toHaveLength(3 + 50)
    expect(new Set(stored).size).toBe(stored.length)
    for (let i = 0; i < 25; i++) {
      expect(stored).toContain(`a${i}`)
      expect(stored).toContain(`b${i}`)
    }
    // The shared prefix stays where it was, and the order is stable on re-read.
    expect(stored.slice(0, 3)).toEqual(['m0', 'm1', 'm2'])
    expect(await threadOf('w-race')).toEqual(stored)
  })

  it('lets a build sweep commit a version while a peer is writing chat', async () => {
    await setWidgetChat('w-both', [msg('m0')])
    // The server-side sweep commits the build…
    const version = await addVersion('w-both', { prompt: 'built', code: 'render()' })
    // …while this tab, which never saw it, settles its own turn.
    await setWidgetChat('w-both', [msg('m0'), msg('m1', { role: 'assistant' })])

    const rec = await getWidgetRecord('w-both')
    expect(rec!.versions).toHaveLength(1)
    expect(rec!.activeVersionId).toBe(version.id)
    expect(rec!.chat!.map((m) => m.id)).toEqual(['m0', 'm1'])
  })
})

// ---------------------------------------------------------------------------------
// Archive → the conversation must survive the record's deletion
// ---------------------------------------------------------------------------------

describe('closing a widget', () => {
  it('carries the conversation into an entry that already existed for the same code', async () => {
    // Exactly the production sequence. A build files a library entry with no chat…
    const version = await addVersion('w-close', { prompt: 'chart', code: 'render(chart)' })
    const thread = [msg('m0'), msg('m1', { role: 'assistant', versionId: version.id, builtVersion: true })]
    await setWidgetChat('w-close', thread)
    const rec = await getWidgetRecord('w-close')
    const entry = await saveToLibrary({
      title: 'Chart',
      versions: rec!.versions,
      activeVersionId: rec!.activeVersionId
    })
    expect(entry.chat).toBeUndefined()

    // …then closing the widget archives it, dedupes onto that entry, and deletes the
    // record. Before the merge, the thread died right here.
    await mergeLibraryEntryHistory(entry.id, {
      chat: rec!.chat,
      versions: rec!.versions,
      activeVersionId: rec!.activeVersionId
    })
    await deleteWidgetRecord('w-close')

    expect(await getWidgetRecord('w-close')).toBeUndefined()
    const [archived] = await getLibrary()
    expect(archived!.chat?.map((m) => m.id)).toEqual(['m0', 'm1'])
    // And the authors came with it.
    expect(archived!.chat![0]!.author?.username).toBe('ada')
  })

  it('survives repeated close/redeploy cycles without duplicating or shedding turns', async () => {
    let entryId = ''
    const thread: WidgetChatMessage[] = []
    for (let cycle = 0; cycle < 8; cycle++) {
      tick()
      const widgetId = `w-cycle-${cycle}`
      thread.push(msg(`c${cycle}`))
      await addVersion(widgetId, { prompt: `p${cycle}`, code: 'same code, unchanged' })
      await setWidgetChat(widgetId, thread)
      const rec = await getWidgetRecord(widgetId)

      if (!entryId) {
        entryId = (await saveToLibrary({
          title: 'Cycled',
          versions: rec!.versions,
          activeVersionId: rec!.activeVersionId,
          chat: rec!.chat
        })).id
      } else {
        // Identical active code every time → the dedupe fires on every cycle.
        await mergeLibraryEntryHistory(entryId, { chat: rec!.chat })
      }
      await deleteWidgetRecord(widgetId)
    }

    const [entry] = await getLibrary()
    const ids = entry!.chat!.map((m) => m.id)
    expect(ids).toEqual(thread.map((m) => m.id))
    expect(new Set(ids).size).toBe(ids.length)
  })
})

// ---------------------------------------------------------------------------------
// Publish → install → fork → republish
// ---------------------------------------------------------------------------------

describe('the full publish round trip', () => {
  /** Ada builds a widget with a real history and a real conversation. */
  async function adasWidget() {
    const lineage = newLineage('lin-ada', now, { authorId: ADA.id, authorUsername: ADA.username })
    let parentId: string | undefined
    const thread: WidgetChatMessage[] = []
    for (let i = 0; i < 5; i++) {
      tick()
      const v = await addVersion('w-ada', {
        prompt: `step ${i}`,
        code: `render(step-${i})`,
        parentId,
        provenance: { origin: 'ai', authorId: ADA.id, authorUsername: ADA.username }
      })
      parentId = v.id
      thread.push(msg(`ada-u${i}`), msg(`ada-a${i}`, { role: 'assistant', versionId: v.id, builtVersion: true }))
    }
    await setWidgetChat('w-ada', thread)
    const rec = await getWidgetRecord('w-ada')
    return {
      kind: 'widget' as const,
      title: 'Ada chart',
      versions: rec!.versions,
      activeVersionId: rec!.activeVersionId,
      chat: rec!.chat,
      lineage
    }
  }

  it('public → install → fork → republish keeps every creator in the transcript', async () => {
    const source = await adasWidget()

    // 1. Ada publishes it PUBLIC: code and conversation.
    const published = publishWidgetArtifact(source, { versions: 'all', chat: true })!
    expect(published.versions).toHaveLength(5)
    expect(published.chat).toHaveLength(10)
    expect(published.chat!.every((m) => m.authorUsername === 'ada')).toBe(true)

    // 2. Lin installs it. The lineage is preserved, not re-minted.
    const input = libraryInputFromArtifact(published as WidgetArtifact)
    const install = { source: 'marketplace' as const, at: now, assetId: 'asset-ada-1', assetVersion: 1 }
    await createWidgetRecord(
      'w-lin',
      input.versions,
      input.activeVersionId,
      input.meta,
      copiedLineage(input.lineage!, install),
      input.ancestry
    )
    await setWidgetChat('w-lin', chatFromArtifact(published as WidgetArtifact))

    const installed = await getWidgetRecord('w-lin')
    expect(installed!.lineage!.id).toBe('lin-ada')
    expect(installed!.lineage!.installedFrom?.assetId).toBe('asset-ada-1')
    expect(installed!.chat).toHaveLength(10)
    // Ada's authorship survived the install — this is what stops a fork crediting
    // everything to the person who forked it.
    expect(installed!.chat!.every((m) => m.author?.username === 'ada')).toBe(true)

    // 3. Lin iterates. Their turns are theirs; Ada's are still Ada's.
    tick()
    const linVersion = await addVersion('w-lin', {
      prompt: 'add volume',
      code: 'render(with-volume)',
      parentId: installed!.activeVersionId ?? undefined,
      provenance: { origin: 'ai', authorId: LIN.id, authorUsername: LIN.username }
    })
    const merged = [
      ...installed!.chat!,
      { ...msg('lin-u0', { author: LIN }) },
      { ...msg('lin-a0', { role: 'assistant', author: LIN, versionId: linVersion.id, builtVersion: true }) }
    ]
    await setWidgetChat('w-lin', merged)

    // 4. Lin republishes the remix, public.
    const forked = await getWidgetRecord('w-lin')
    const remix = publishWidgetArtifact(
      {
        kind: 'widget',
        title: 'Lin chart',
        versions: forked!.versions,
        activeVersionId: forked!.activeVersionId,
        chat: forked!.chat,
        lineage: forked!.lineage
      },
      { versions: 'all', chat: true }
    )!

    // BOTH creators are named in the published transcript, each on their own turns.
    const authors = new Set(remix.chat!.map((m) => m.authorUsername))
    expect(authors).toEqual(new Set(['ada', 'lin']))
    expect(remix.chat!.filter((m) => m.authorUsername === 'ada')).toHaveLength(10)
    expect(remix.chat!.filter((m) => m.authorUsername === 'lin')).toHaveLength(2)
    // The remix takes a NEW lineage id — Lin's first commit on someone else's history
    // is a fork, and a fork is a different widget — but it records the edge it came
    // off, so it can never read as something that appeared fully formed.
    expect(remix.lineage!.id).not.toBe('lin-ada')
    expect(remix.lineage!.forkedFrom?.lineageId).toBe('lin-ada')
    // The fork edge names whose work it came off, and the lineage still names who
    // started it — neither can be laundered away by republishing.
    expect(remix.lineage!.originAuthorUsername).toBe('ada')
    // A reader can follow each turn back to a profile.
    expect(remix.chat!.find((m) => m.authorUsername === 'ada')!.authorAvatarUrl).toBe(ADA.avatarUrl)
  })

  it('private hands over the code and none of the words', async () => {
    const source = await adasWidget()
    const published = publishWidgetArtifact(source, { versions: 'all', chat: false })!
    expect(published.versions).toHaveLength(5)
    expect(published.chat).toBeUndefined()
    expect(published.versions.every((v) => v.prompt === '')).toBe(true)

    const installed = libraryInputFromArtifact(published as WidgetArtifact)
    expect(installed.chat).toBeUndefined()
    // Attribution is not disclosure: the installer still knows who wrote the code.
    expect(published.versions[0]!.provenance?.authorUsername).toBe('ada')
  })

  it('compiled hands over one runnable version and marks the copy read-only', async () => {
    const source = await adasWidget()
    const published = publishWidgetArtifact(source, { versions: 'latest', chat: false, compiled: true })!
    expect(published.versions).toHaveLength(1)
    expect(published.chat).toBeUndefined()
    expect(published.scope).toEqual({ versions: 'latest', chat: false, compiled: true })

    const { originFromInstall } = await import('~/marketplace/assetTypes')
    const { isCompiledWidget } = await import('~/widgets/compiled')
    const origin = originFromInstall(
      {
        assetId: 'asset-compiled',
        kind: 'widget',
        rootId: 'root-c',
        parentId: null,
        version: 1,
        authorId: ADA.id,
        authorUsername: 'ada',
        originAuthorUsername: 'ada',
        title: 'Ada chart',
        description: '',
        category: 'other',
        tags: [],
        connectors: [],
        publishedAt: '2026-08-02T00:00:00Z',
        payload: published as never
      },
      now
    )
    expect(origin.compiled).toBe(true)

    const input = libraryInputFromArtifact(published as WidgetArtifact)
    await createWidgetRecord('w-compiled', input.versions, input.activeVersionId, undefined, undefined, undefined, origin)
    const rec = await getWidgetRecord('w-compiled')
    expect(rec!.versions).toHaveLength(1)
    // The one place the whole app asks "may this be changed?".
    expect(isCompiledWidget(rec)).toBe(true)
  })

  it('never lets a copy inherit a conversation the author did not publish', async () => {
    const source = await adasWidget()
    // Default scope: the head, no words.
    const published = publishWidgetArtifact(source)!
    const input = libraryInputFromArtifact(published as WidgetArtifact)
    await createWidgetRecord('w-quiet', input.versions, input.activeVersionId)
    const rec = await getWidgetRecord('w-quiet')
    expect(rec!.chat).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------------
// Rollback, mid-flight
// ---------------------------------------------------------------------------------

describe('re-versioning under churn', () => {
  it('honours a rollback even while later commits keep arriving', async () => {
    const versions = []
    let parentId: string | undefined
    for (let i = 0; i < 10; i++) {
      tick()
      const v = await addVersion('w-roll', { prompt: `p${i}`, code: `c${i}`, parentId })
      parentId = v.id
      versions.push(v)
    }
    // Roll back to the third commit…
    await setActiveVersion('w-roll', versions[2]!.id)
    expect((await getWidgetRecord('w-roll'))!.activeVersionId).toBe(versions[2]!.id)

    // …then a new build lands on top. The pointer follows the new commit, and the
    // whole history — including the branch that was rolled back past — is intact.
    tick()
    const next = await addVersion('w-roll', { prompt: 'from v3', code: 'c-new', parentId: versions[2]!.id })
    const rec = await getWidgetRecord('w-roll')
    expect(rec!.activeVersionId).toBe(next.id)
    expect(rec!.versions).toHaveLength(11)
    expect(rec!.versions.find((v) => v.id === next.id)!.parentId).toBe(versions[2]!.id)
  })
})
