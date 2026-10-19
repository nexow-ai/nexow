// @vitest-environment node
//
// A bot's history → a widget's: ids re-minted and parents remapped through the chain,
// provenance copied, hashes recomputed over the tree, an unparseable spec still a rung,
// the conversion version appended and active, chat rows mapped with their version links.

import { describe, it, expect } from 'vitest'
import { CONVERTED_PROMPT, convertBotVersions, invalidSpecTree, type BotMessageRow } from '~/widgets/apps/convert/versions'
import { LEGACY_BOT_DOC_PATH } from '~/widgets/apps/convert/fromBot'
import { serializeBotDoc } from '~/bots/source'
import type { BotVersion } from '~/bots/versions'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import { BACKEND_ENTRY, MANIFEST_PATH, versionFiles } from '~/widgets/files'
import { parseManifest } from '~/widgets/apps/manifest'
import { BOT_ID, docFor, loadBackend } from './harness'

const minter = () => {
  let n = 0
  return () => `new-${++n}`
}

const fileOf = (files: { path: string; code: string }[], path: string) => files.find((f) => f.path === path)?.code ?? ''

function history(): BotVersion[] {
  const v1 = serializeBotDoc(docFor('threshold', { schedule: '5m' }))
  const v2 = serializeBotDoc(docFor('threshold', { schedule: '1h', delivery: ['bus'] }))
  return [
    // newest-first, the order the database hands them out
    { id: 'old-3', prompt: 'hand edit', code: '{"title": "broken", "spec": { "processor": "nope" }}', createdAt: 300, parentId: 'old-2', provenance: { origin: 'manual', authorId: 'u1', authorUsername: 'alex' } },
    { id: 'old-2', prompt: 'make it hourly on the bus', code: v2, createdAt: 200, parentId: 'old-1', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }, provenance: { origin: 'ai', authorId: 'u1', authorUsername: 'alex', model: 'claude-sonnet-5', mode: 'platform', codeHash: 'stale' } },
    { id: 'old-1', prompt: 'ETH above 4000', code: v1, createdAt: 100, provenance: { origin: 'ai', authorId: 'u1', authorUsername: 'alex', model: 'claude-sonnet-5', mode: 'platform' } }
  ]
}

const messages: BotMessageRow[] = [
  { id: 'm2', role: 'assistant', content: 'Done — hourly, on the bus.', created_at: '2026-01-01T00:00:02.000Z', version_id: 'old-2', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  { id: 'm1', role: 'user', content: 'make it hourly on the bus', created_at: '2026-01-01T00:00:01.000Z', version_id: null },
  { id: 'm3', role: 'assistant', content: 'failed', created_at: '2026-01-01T00:00:03.000Z', version_id: null, meta: { error: true, retryable: true } }
]

describe('convertBotVersions', () => {
  it('remaps the chain oldest-first with fresh ids and parent links', () => {
    const out = convertBotVersions({ botId: BOT_ID, versions: history(), messages: [], mintId: minter(), author: { authorId: 'u1', authorUsername: 'alex' } })
    expect(out.versions.map((v) => v.id)).toEqual(['new-1', 'new-2', 'new-3', 'new-4'])
    expect(out.versions.map((v) => v.parentId)).toEqual([undefined, 'new-1', 'new-2', 'new-3'])
    expect(out.versions.map((v) => v.createdAt)).toEqual([100, 200, 300, 301])
    expect(out.idMap).toEqual({ 'old-1': 'new-1', 'old-2': 'new-2', 'old-3': 'new-3' })
    expect(out.versions.map((v) => v.prompt)).toEqual(['ETH above 4000', 'make it hourly on the bus', 'hand edit', CONVERTED_PROMPT])
  })

  it('every version is a full app tree rendered from that version\'s doc', () => {
    const out = convertBotVersions({ botId: BOT_ID, versions: history(), messages: [], mintId: minter() })
    const first = versionFiles(out.versions[0])
    const second = versionFiles(out.versions[1])
    expect(parseManifest(fileOf(first, MANIFEST_PATH)).manifest?.jobs).toEqual({ tick: { schedule: '5m' } })
    expect(parseManifest(fileOf(second, MANIFEST_PATH)).manifest?.jobs).toEqual({ tick: { schedule: '1h' } })
    expect(fileOf(first, LEGACY_BOT_DOC_PATH)).toBe(history()[2]!.code)
    // `code` is the entry module, so legacy readers see the monitor frontend
    expect(out.versions[0]!.code).toContain('export async function render(ctx)')
    expect(out.versions[0]!.files!.length).toBe(5)
  })

  it('copies provenance field for field and recomputes the hash over the tree', () => {
    const out = convertBotVersions({ botId: BOT_ID, versions: history(), messages: [], mintId: minter() })
    const v2 = out.versions[1]!
    expect(v2.provenance).toEqual({
      origin: 'ai', authorId: 'u1', authorUsername: 'alex', model: 'claude-sonnet-5', mode: 'platform',
      codeHash: hashWidgetFiles(versionFiles(v2))
    })
    expect(v2.provenance!.codeHash).not.toBe('stale')
    expect(v2.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })
    expect(out.versions[0]!.usage).toBeUndefined()
  })

  it('an unparseable spec becomes a rung whose backend throws "legacy spec invalid"', async () => {
    const out = convertBotVersions({ botId: BOT_ID, versions: history(), messages: [], mintId: minter() })
    const broken = versionFiles(out.versions[2])
    expect(fileOf(broken, LEGACY_BOT_DOC_PATH)).toBe(`${history()[0]!.code}\n`)
    const backend = fileOf(broken, BACKEND_ENTRY)
    expect(backend).toContain('legacy spec invalid')
    const mod = loadBackend(backend)
    expect(() => mod.jobs!.tick!({})).toThrow(/^legacy spec invalid: unknown processor 'nope'/)
    expect(parseManifest(fileOf(broken, MANIFEST_PATH)).ok).toBe(true)
    expect(out.versions[2]!.provenance).toMatchObject({ origin: 'manual', authorId: 'u1', authorUsername: 'alex' })
  })

  it('the final version is the conversion, built from the newest PARSEABLE doc, and is active', () => {
    const out = convertBotVersions({ botId: BOT_ID, versions: history(), messages: [], mintId: minter(), author: { authorId: 'u1', authorUsername: 'alex' } })
    const final = out.versions[3]!
    expect(out.activeVersionId).toBe(final.id)
    expect(final.prompt).toBe(CONVERTED_PROMPT)
    expect(final.createdAt).toBe(301)
    expect(final.provenance).toEqual({ origin: 'import', authorId: 'u1', authorUsername: 'alex', codeHash: hashWidgetFiles(versionFiles(final)) })
    // old-3 was broken, so the conversion renders old-2's doc (hourly, on the bus)
    expect(parseManifest(fileOf(versionFiles(final), MANIFEST_PATH)).manifest?.jobs).toEqual({ tick: { schedule: '1h' } })
  })

  it('prefers the row\'s current doc for the final version when given', () => {
    const current = docFor('threshold', { schedule: '1d' })
    const out = convertBotVersions({ botId: BOT_ID, versions: history(), messages: [], mintId: minter(), current })
    expect(parseManifest(fileOf(versionFiles(out.versions[3]), MANIFEST_PATH)).manifest?.jobs).toEqual({ tick: { schedule: '1d' } })
  })

  it('a bot with no history still gets its conversion version', () => {
    const out = convertBotVersions({ botId: BOT_ID, versions: [], messages: [], mintId: minter(), current: docFor('digest') })
    expect(out.versions).toHaveLength(1)
    expect(out.versions[0]!.id).toBe('new-1')
    expect(out.versions[0]!.parentId).toBeUndefined()
    expect(out.activeVersionId).toBe('new-1')
  })

  it('maps chat rows in time order with version links remapped', () => {
    const out = convertBotVersions({ botId: BOT_ID, versions: history(), messages, mintId: minter() })
    expect(out.chat.map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
    expect(out.chat[0]).toEqual({ id: 'm1', role: 'user', content: 'make it hourly on the bus', at: Date.parse('2026-01-01T00:00:01.000Z') })
    expect(out.chat[1]).toEqual({
      id: 'm2', role: 'assistant', content: 'Done — hourly, on the bus.', at: Date.parse('2026-01-01T00:00:02.000Z'),
      versionId: 'new-2', builtVersion: true, builtAt: Date.parse('2026-01-01T00:00:02.000Z'),
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
    })
    expect(out.chat[2]).toMatchObject({ id: 'm3', role: 'assistant', error: true, retryable: true })
    expect(out.chat[2]!.versionId).toBeUndefined()
  })

  it('is deterministic for the same inputs', () => {
    const a = convertBotVersions({ botId: BOT_ID, versions: history(), messages, mintId: minter() })
    const b = convertBotVersions({ botId: BOT_ID, versions: history(), messages, mintId: minter() })
    expect(a).toEqual(b)
  })
})

describe('invalidSpecTree', () => {
  it('keeps the raw text, carries the reason in the thrown error and the README', () => {
    const files = invalidSpecTree(BOT_ID, '{"title": "Old"}', 'spec.source is required')
    expect(fileOf(files, LEGACY_BOT_DOC_PATH)).toBe('{"title": "Old"}\n')
    expect(fileOf(files, 'README.md')).toContain('spec.source is required')
    const manifest = parseManifest(fileOf(files, MANIFEST_PATH))
    expect(manifest.ok).toBe(true)
    expect(manifest.manifest?.name).toBe('Old')
    expect(manifest.manifest?.jobs).toBeUndefined()
  })
})
