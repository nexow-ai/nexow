// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { sanitizePostArtifact } from '../../server/utils/communityArtifact'

const fullArtifact = {
  kind: 'widget',
  title: 'Ticker',
  activeVersionId: 'v2',
  versions: [
    { id: 'v1', code: 'old', createdAt: 1, prompt: 'secret prompt one' },
    { id: 'v2', code: 'current', createdAt: 2, prompt: 'secret prompt two' },
    { id: 'v3', code: 'wip', createdAt: 3, prompt: 'secret prompt three' }
  ]
}

describe('sanitizePostArtifact', () => {
  it('keeps only the active version and strips prompts', () => {
    const out = sanitizePostArtifact('widget', fullArtifact) as Record<string, unknown>
    expect(out.kind).toBe('widget')
    expect(out.title).toBe('Ticker')
    expect(out.versionCount).toBe(3)
    const versions = out.versions as Array<Record<string, unknown>>
    expect(versions).toHaveLength(1)
    expect(versions[0]).toEqual({ id: 'v2', code: 'current', createdAt: 2, prompt: '' })
    expect(JSON.stringify(out)).not.toContain('secret prompt')
  })

  it('falls back to a lone version when the active pointer is missing', () => {
    const artifact = {
      kind: 'widget',
      title: 'Solo',
      activeVersionId: null,
      versions: [{ id: 'v1', code: 'only', createdAt: 1, prompt: 'hidden' }]
    }
    const out = sanitizePostArtifact('widget', artifact) as Record<string, unknown>
    const versions = out.versions as Array<Record<string, unknown>>
    expect(versions).toHaveLength(1)
    expect(versions[0]!.code).toBe('only')
    expect(versions[0]!.prompt).toBe('')
  })

  it('returns an empty version list when nothing resolves', () => {
    const artifact = { kind: 'widget', title: 'Multi', activeVersionId: 'nope', versions: [
      { id: 'a', code: 'x', createdAt: 1 },
      { id: 'b', code: 'y', createdAt: 2 }
    ] }
    const out = sanitizePostArtifact('widget', artifact) as Record<string, unknown>
    expect(out.versions).toEqual([])
    expect(out.versionCount).toBe(2)
  })

  it('carries the active version\'s file tree — its entry imports the libs', () => {
    const files = [
      { path: 'lib/hall.js', code: 'export const hall = 1' },
      { path: 'index.js', code: 'import { hall } from "./lib/hall.js"' }
    ]
    const out = sanitizePostArtifact('widget', {
      kind: 'widget',
      title: 'Ninja',
      activeVersionId: 'v2',
      versions: [
        { id: 'v1', code: 'old', createdAt: 1, files: [{ path: 'index.js', code: 'old' }, { path: 'lib/old.js', code: 'secret' }] },
        { id: 'v2', code: files[1]!.code, createdAt: 2, prompt: 'hidden', files }
      ]
    }) as Record<string, unknown>
    const [version] = out.versions as Array<Record<string, unknown>>
    // Entry first, the rest sorted — the canonical tree.
    expect(version!.files).toEqual([files[1], files[0]])
    expect(JSON.stringify(out)).not.toContain('lib/old.js')
    expect(JSON.stringify(out)).not.toContain('hidden')
  })

  it('drops a tree the sandbox could not link (no entry, bad paths) and keeps the code', () => {
    const out = sanitizePostArtifact('widget', {
      kind: 'widget',
      title: 'Broken',
      activeVersionId: 'v1',
      versions: [{ id: 'v1', code: 'entry', createdAt: 1, files: [
        { path: '../escape.js', code: 'x' },
        { path: 'lib/a.js', code: 'a' },
        { path: 'lib/b.js', code: 'b' }
      ] }]
    }) as Record<string, unknown>
    expect((out.versions as Array<Record<string, unknown>>)[0]).toEqual({ id: 'v1', code: 'entry', createdAt: 1, prompt: '' })
  })

  it('keeps the preview signals and listing stamps the at-rest sanitizer already published', () => {
    const out = sanitizePostArtifact('widget', {
      ...fullArtifact,
      versionCount: 12,
      thumbnail: 'data:image/jpeg;base64,AAAA',
      demo: { v: 1, series: [] },
      lineage: { id: 'lin-1' },
      assetId: 'asset-1',
      rootId: 'root-1',
      locked: true,
      priceUsdc: 4.5
    }) as Record<string, unknown>
    expect(out).toMatchObject({
      versionCount: 12,
      thumbnail: 'data:image/jpeg;base64,AAAA',
      demo: { v: 1, series: [] },
      lineage: { id: 'lin-1' },
      assetId: 'asset-1',
      rootId: 'root-1',
      locked: true,
      priceUsdc: 4.5
    })
  })

  it('refuses a thumbnail that is not an image data URL', () => {
    const out = sanitizePostArtifact('widget', { ...fullArtifact, thumbnail: 'javascript:alert(1)', locked: 'yes', priceUsdc: -1 }) as Record<string, unknown>
    expect(out).not.toHaveProperty('thumbnail')
    expect(out).not.toHaveProperty('locked')
    expect(out).not.toHaveProperty('priceUsdc')
  })

  // A screen / workspace post carries its preview as-is, plus a picture that must be one.
  it('keeps a screen or workspace post\'s picture only when it is an image data URL', () => {
    const PIC = 'data:image/jpeg;base64,c2hvdA=='
    const preview = { kind: 'screen', title: 'Desk', boxes: [{ fx: 0, fy: 0, fw: 1, fh: 1 }] }
    expect(sanitizePostArtifact('screen', { ...preview, thumbnail: PIC })).toEqual({ ...preview, thumbnail: PIC })
    expect(sanitizePostArtifact('screen', { ...preview, thumbnail: 'javascript:alert(1)' })).toEqual(preview)
    expect(sanitizePostArtifact('workspace', { kind: 'workspace', thumbnail: `data:image/jpeg;base64,${'x'.repeat(200_001)}` }))
      .toEqual({ kind: 'workspace' })
    expect(sanitizePostArtifact('screen', preview)).toBe(preview)
  })

  it('passes non-widget artifacts through and nulls malformed widget payloads', () => {
    expect(sanitizePostArtifact('text', null)).toBeNull()
    expect(sanitizePostArtifact('text', { any: 'thing' })).toEqual({ any: 'thing' })
    expect(sanitizePostArtifact('widget', 'not-an-object')).toBeNull()
    expect(sanitizePostArtifact('widget', ['array'])).toBeNull()
  })

  it('keeps the icon and the active version\'s commit identity (0192), nothing else of it', () => {
    const out = sanitizePostArtifact('widget', {
      ...fullArtifact,
      icon: { kind: 'glyph', url: 'https://cdn.test/i.png', glyph: 'zap' },
      versions: [
        { id: 'v1', code: 'old', createdAt: 1, prompt: 'secret', provenance: { origin: 'ai', commitId: 'aaaaaaaaaaaaaaaa-1' } },
        { id: 'v2', code: 'current', createdAt: 2, prompt: 'secret', provenance: { origin: 'ai', commitId: 'bbbbbbbbbbbbbbbb-2', n: 1 } }
      ]
    }) as { icon?: unknown, versions: Array<{ provenance?: unknown, prompt: string }> }
    expect(out.icon).toEqual({ kind: 'glyph', url: 'https://cdn.test/i.png', glyph: 'zap' })
    expect(out.versions).toHaveLength(1)
    expect(out.versions[0]!.provenance).toEqual({ origin: 'ai', commitId: 'bbbbbbbbbbbbbbbb-2', n: 1 })
    expect(out.versions[0]!.prompt).toBe('')
  })
})
