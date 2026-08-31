// Multi-file widgets travel to the community / marketplace WITH their files. Both
// projections rebuild each published version field-by-field, and used to copy `code`
// alone — so an installer received index.js importing files that never left the
// author's machine.
import { describe, it, expect } from 'vitest'
import {
  feedWidgetArtifact,
  publishWidgetArtifact,
  resolveActiveWidgetCode,
  resolveActiveWidgetVersion
} from '~/utils/community/widgetArtifact'
import type { WidgetArtifact } from '~/types/profileFeed'

const entry = "import { a } from './lib/a.js'\nexport async function render(ctx){ ctx.mount.textContent = a }"
const tree = [
  { path: 'lib/a.js', code: 'export const a = 1' },
  { path: 'index.js', code: entry }
]
// `chat` is left off: publishWidgetArtifact takes the local (unpublished) chat shape.
const artifact = (over: Partial<Omit<WidgetArtifact, 'chat'>> = {}): Omit<WidgetArtifact, 'chat'> => ({
  kind: 'widget',
  title: 'Sun & moon',
  activeVersionId: 'v2',
  versions: [
    { id: 'v1', prompt: 'first', code: 'export function render(){}', createdAt: 1 },
    { id: 'v2', prompt: 'split it', code: entry, files: tree, createdAt: 2 }
  ],
  ...over
})

describe('resolveActiveWidgetVersion', () => {
  it('returns the active version whole, so a host can mount its tree', () => {
    const v = resolveActiveWidgetVersion(artifact())!
    expect(v.id).toBe('v2')
    expect(v.files).toEqual(tree)
    expect(resolveActiveWidgetCode(artifact())).toBe(entry)
  })

  it('is null for a blank or missing active version', () => {
    expect(resolveActiveWidgetVersion(artifact({ activeVersionId: 'nope', versions: artifact().versions }))).toBeNull()
    expect(resolveActiveWidgetVersion(artifact({ versions: [{ id: 'v2', prompt: '', code: '   ', createdAt: 1 }] }))).toBeNull()
  })
})

describe('published versions carry their file tree', () => {
  it('publishWidgetArtifact keeps files on a tree version, normalised entry-first', () => {
    const payload = publishWidgetArtifact(artifact())!
    expect(payload.versions).toHaveLength(1)
    expect(payload.versions[0]!.code).toBe(entry)
    expect(payload.versions[0]!.files?.map((f) => f.path)).toEqual(['index.js', 'lib/a.js'])
  })

  it('publishWidgetArtifact writes no files key for a single-file version (bytes and hash unchanged)', () => {
    const payload = publishWidgetArtifact(artifact({ activeVersionId: 'v1' }))!
    expect(payload.versions[0]!.id).toBe('v1')
    expect(payload.versions[0]).not.toHaveProperty('files')
  })

  it('the whole rail carries each version\'s own tree', () => {
    const payload = publishWidgetArtifact(artifact(), { versions: 'all', chat: false })!
    expect(payload.versions.map((v) => v.id)).toEqual(['v1', 'v2'])
    expect(payload.versions[0]).not.toHaveProperty('files')
    expect(payload.versions[1]!.files?.length).toBe(2)
  })

  it('feedWidgetArtifact keeps files on the head it shares', () => {
    const feed = feedWidgetArtifact(artifact())!
    expect(feed.versions[0]!.files?.map((f) => f.path)).toEqual(['index.js', 'lib/a.js'])
    expect(feedWidgetArtifact(artifact({ activeVersionId: 'v1' }))!.versions[0]).not.toHaveProperty('files')
  })

  it('drops a tree that is not really one (a lone entry, or only invalid paths)', () => {
    const lone = artifact({ versions: [{ id: 'v2', prompt: '', code: entry, files: [{ path: 'index.js', code: entry }], createdAt: 1 }] })
    expect(publishWidgetArtifact(lone)!.versions[0]).not.toHaveProperty('files')
    const hostile = artifact({ versions: [{ id: 'v2', prompt: '', code: entry, files: [{ path: 'index.js', code: entry }, { path: '../../etc/passwd.js', code: 'x' }], createdAt: 1 }] })
    expect(publishWidgetArtifact(hostile)!.versions[0]).not.toHaveProperty('files')
  })
})
