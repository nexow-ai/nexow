// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { WidgetRecord, WidgetVersion } from '~/widgets/db'
import { commitIdOf } from '~/widgets/commitId'
import { planRepoPush } from '~/widgets/repo/plan'
import { materializeCheckout } from '~/widgets/repo/checkout'
import { hiddenForkCounts, layoutRepoGraph, orderLanes } from '~/widgets/repo/graph'
import { parseCheckout, parseRepoLink, parseTree } from '~/widgets/repo/parse'
import { repoForPublish } from '~/widgets/repo/sync'
import type { RepoCommit, WidgetRepo } from '~/widgets/repo/types'

// The registry client's pure parts: what a device pushes (only its own commits, in its own
// lineage, with code only where the repo publishes code), how a checkout becomes a local
// copy (commit ids kept, the tree intact, the chat linked), and how a tree of forks is laid
// out as lanes.

const ME = 'a0000000-0000-4000-8000-000000000001'
const THEM = 'b0000000-0000-4000-8000-000000000002'

function v(id: string, createdAt: number, over: Partial<WidgetVersion> = {}): WidgetVersion {
  return {
    id,
    prompt: `prompt ${id}`,
    code: `render(${id})`,
    createdAt,
    ...over,
    provenance: { origin: 'ai', authorId: ME, codeHash: `${id.padEnd(16, '0')}`, lineageId: 'L1', ...over.provenance }
  }
}

function record(versions: WidgetVersion[], over: Partial<WidgetRecord> = {}) {
  return { versions, activeVersionId: versions.at(-1)?.id ?? null, lineage: { id: 'L1', createdAt: 0 }, chat: [], ...over }
}

describe('planRepoPush', () => {
  it('pushes my commits in this lineage, oldest first, code only in a code repo', () => {
    const r = record([v('b', 20), v('a', 10)])
    const meta = planRepoPush({ record: r, lineageId: 'L1', me: ME, visibility: 'metadata', pushed: new Set() })
    expect(meta.batches.flat().map((c) => c.createdAt)).toEqual([10, 20])
    expect(meta.batches.flat().every((c) => c.code === undefined)).toBe(true)
    const source = planRepoPush({ record: r, lineageId: 'L1', me: ME, visibility: 'source', pushed: new Set() })
    expect(source.batches.flat().every((c) => typeof c.code === 'string' && c.prompt === undefined)).toBe(true)
    const pub = planRepoPush({ record: r, lineageId: 'L1', me: ME, visibility: 'public', pushed: new Set() })
    expect(pub.batches.flat()[0]!.prompt).toBe('prompt a')
  })

  it('never pushes someone else\'s commit, an inherited one, or one already pushed', () => {
    const theirs = v('t', 5, { provenance: { origin: 'ai', authorId: THEM, lineageId: 'L1' } })
    const inherited = v('i', 6, { provenance: { origin: 'ai', authorId: ME, lineageId: 'L0' } })
    const done = v('d', 7)
    const fresh = v('f', 8)
    const plan = planRepoPush({
      record: record([theirs, inherited, done, fresh]),
      lineageId: 'L1', me: ME, visibility: 'source', pushed: new Set([commitIdOf(done)])
    })
    expect(plan.batches.flat().map((c) => c.id)).toEqual([commitIdOf(fresh)])
  })

  it('opens only the head\'s code when the publish sent "latest version only"', () => {
    const r = record([v('a', 10), v('b', 20)])
    const plan = planRepoPush({ record: r, lineageId: 'L1', me: ME, visibility: 'source', pushed: new Set(), withBody: (id) => id === 'b' })
    const [a, b] = plan.batches.flat()
    expect(a!.code).toBeUndefined()
    expect(b!.code).toBe('render(b)')
    expect(b!.head).toBe(true)
  })

  it('pushes my own turns of a public repo, never ones the copy arrived with', () => {
    const r = record([v('a', 10)], {
      chat: [
        { id: 'm1', role: 'user', content: 'mine', at: 9 },
        { id: 'pub-0-x', role: 'user', content: 'published with the copy' },
        { id: 'repo-t1', role: 'user', content: 'checked out with the copy' },
        { id: 'm2', role: 'assistant', content: 'theirs', author: { id: THEM } },
        { id: 'm3', role: 'assistant', content: 'built', versionId: 'a', author: { id: ME } }
      ]
    })
    const plan = planRepoPush({ record: r, lineageId: 'L1', me: ME, visibility: 'public', pushed: new Set() })
    expect(plan.turns.map((t) => t.id)).toEqual(['m1', 'm3'])
    expect(plan.turns[1]!.commitId).toBe(commitIdOf(r.versions[0]!))
  })

  it('numbers and links versions committed before stamping, instead of filing them as parentless v0s', () => {
    const bare = (id: string, at: number, parentId?: string): WidgetVersion => ({
      id, prompt: '', code: `render(${id})`, createdAt: at, ...(parentId ? { parentId } : {}),
      provenance: { origin: 'ai', authorId: ME }
    })
    const r = record([bare('a', 10), bare('b', 20, 'a'), bare('c', 30, 'b')])
    const plan = planRepoPush({ record: r, lineageId: 'L1', me: ME, visibility: 'metadata', pushed: new Set() })
    const [a, b, c] = plan.batches.flat()
    expect([a!.n, b!.n, c!.n]).toEqual([0, 1, 2])
    expect(a!.parentId).toBeUndefined()
    expect(b!.parentId).toBe(commitIdOf(r.versions[0]!))
    expect(c!.parentId).toBe(commitIdOf(r.versions[1]!))
  })

  it('batches at 50 commits', () => {
    const many = Array.from({ length: 120 }, (_, i) => v(`v${i}`, i + 1))
    const plan = planRepoPush({ record: record(many), lineageId: 'L1', me: ME, visibility: 'metadata', pushed: new Set() })
    expect(plan.batches.map((b) => b.length)).toEqual([50, 50, 20])
  })
})

describe('repoForPublish', () => {
  it('maps the publish shape onto a repo', () => {
    expect(repoForPublish({ chat: true })).toEqual({ visibility: 'public', sync: true })
    expect(repoForPublish({ chat: false })).toEqual({ visibility: 'source', sync: true })
    expect(repoForPublish({ compiled: true, chat: true })).toEqual({ visibility: 'metadata', sync: false })
    expect(repoForPublish({ chat: true }, true)).toEqual({ visibility: 'metadata', sync: false })
  })
})

const repo = (over: Partial<WidgetRepo> & { lineageId: string }): WidgetRepo => ({
  rootLineageId: 'L1', title: 'BTC', visibility: 'source', sync: true, commitCount: 0, forkCount: 0, cloneCount: 0, ...over
})
const commit = (over: Partial<RepoCommit> & { id: string; lineageId: string }): RepoCommit => ({
  n: 0, origin: 'ai', createdAt: 0, ...over
})

describe('checkout → local copy', () => {
  const result = {
    repo: repo({ lineageId: 'L2', forkedFromLineageId: 'L1', forkedFromCommitId: 'aaaaaaaaaaaaaaab-2', ownerId: THEM, ownerUsername: 'bob', visibility: 'public' }),
    commit: commit({ id: 'bbbbbbbbbbbbbbbb-a', lineageId: 'L2', n: 2, parentId: 'aaaaaaaaaaaaaaab-2', parentLineageId: 'L1', createdAt: 30, authorId: THEM }),
    path: [
      commit({ id: 'aaaaaaaaaaaaaaaa-1', lineageId: 'L1', n: 0, createdAt: 10, authorId: ME, authorUsername: 'alice' }),
      commit({ id: 'aaaaaaaaaaaaaaab-2', lineageId: 'L1', n: 1, parentId: 'aaaaaaaaaaaaaaaa-1', createdAt: 20, authorId: ME }),
      commit({ id: 'bbbbbbbbbbbbbbbb-a', lineageId: 'L2', n: 2, parentId: 'aaaaaaaaaaaaaaab-2', parentLineageId: 'L1', createdAt: 30, authorId: THEM, fork: true })
    ],
    bodies: {
      'aaaaaaaaaaaaaaab-2': { lineageId: 'L1', code: 'alice v1' },
      'bbbbbbbbbbbbbbbb-a': { lineageId: 'L2', code: 'bob v2', prompt: 'make it red' }
    },
    chat: [
      { id: 't1', lineageId: 'L1', role: 'assistant' as const, content: 'built v1', at: 21, commitId: 'aaaaaaaaaaaaaaab-2', authorId: ME },
      { id: 't2', lineageId: 'L2', role: 'user' as const, content: 'make it red', at: 29, authorId: THEM }
    ]
  }

  it('keeps commit ids and the tree, and leaves code-less commits as ancestry', () => {
    const copy = materializeCheckout(result)!
    expect(copy.versions.map((x) => x.provenance?.commitId)).toEqual(['aaaaaaaaaaaaaaab-2', 'bbbbbbbbbbbbbbbb-a'])
    expect(copy.versions[1]!.parentId).toBe(copy.versions[0]!.id)
    expect(copy.versions[0]!.parentId).toBeUndefined() // its parent stayed ancestry
    expect(copy.ancestry.map((c) => c.id)).toEqual(['aaaaaaaaaaaaaaaa-1'])
    expect(copy.activeVersionId).toBe(copy.versions[1]!.id)
    expect(copy.versions[1]!.prompt).toBe('make it red')
  })

  it('is the same widget as the repo it came from, and remembers the fork it is', () => {
    const copy = materializeCheckout(result)!
    expect(copy.lineage.id).toBe('L2')
    expect(copy.lineage.originAuthorUsername).toBe('alice')
    expect(copy.lineage.forkedFrom).toMatchObject({ lineageId: 'L1', atCommitId: 'aaaaaaaaaaaaaaab-2', atVersion: 1 })
    expect(copy.upstream).toEqual({ lineageId: 'L2', visibility: 'public' })
  })

  it('links build turns to their commits and marks them as arrived', () => {
    const copy = materializeCheckout(result)!
    expect(copy.chat[0]).toMatchObject({ id: 'repo-t1', commitId: 'aaaaaaaaaaaaaaab-2', builtVersion: true })
    expect(copy.chat[1]!.author).toEqual({ id: THEM })
  })

  it('installs nothing when the commit itself has no readable code', () => {
    expect(materializeCheckout({ ...result, bodies: { 'aaaaaaaaaaaaaaab-2': result.bodies['aaaaaaaaaaaaaaab-2'] } })).toBeNull()
  })
})

describe('graph layout', () => {
  const repos = [
    repo({ lineageId: 'L1', lastCommitAt: 10 }),
    repo({ lineageId: 'L3', forkedFromLineageId: 'L2', forkVerified: true, lastCommitAt: 50 }),
    repo({ lineageId: 'L2', forkedFromLineageId: 'L1', forkVerified: true, lastCommitAt: 40 }),
    repo({ lineageId: 'L4', forkedFromLineageId: 'L1', forkVerified: true, lastCommitAt: 45 })
  ]

  it('puts the original first and each fork right of what it forked', () => {
    expect(orderLanes(repos, 'L1').map((l) => [l.repo.lineageId, l.depth])).toEqual([['L1', 0], ['L4', 1], ['L2', 1], ['L3', 2]])
  })

  it('draws commits newest first, with an edge into the parent — across lanes at a fork', () => {
    const commits = new Map<string, RepoCommit[]>([
      ['L1', [commit({ id: 'aaaaaaaaaaaaaaaa-1', lineageId: 'L1', createdAt: 1 }), commit({ id: 'aaaaaaaaaaaaaaab-2', lineageId: 'L1', n: 1, parentId: 'aaaaaaaaaaaaaaaa-1', createdAt: 2 })]],
      ['L2', [commit({ id: 'bbbbbbbbbbbbbbbb-3', lineageId: 'L2', n: 1, parentId: 'aaaaaaaaaaaaaaaa-1', parentLineageId: 'L1', createdAt: 3 })]]
    ])
    const layout = layoutRepoGraph({ repos, rootLineageId: 'L1', commits })
    expect(layout.rows.map((r) => r.commit.id)).toEqual(['bbbbbbbbbbbbbbbb-3', 'aaaaaaaaaaaaaaab-2', 'aaaaaaaaaaaaaaaa-1'])
    expect(layout.edges).toContainEqual({ fromRow: 2, fromLane: 0, toRow: 0, toLane: 1, fork: true })
    expect(layout.edges).toContainEqual({ fromRow: 2, fromLane: 0, toRow: 1, toLane: 0, fork: false })
    expect(hiddenForkCounts(repos, new Set(['L1', 'L2']))).toEqual(new Map([['L2', 1], ['L1', 1]]))
  })
})

describe('parsing registry data', () => {
  it('drops unsafe URLs and bad ids, keeps the rest', () => {
    const tree = parseTree({
      rootLineageId: 'L1', chain: ['L1'], more: false,
      repos: [{ lineageId: 'L1', rootLineageId: 'L1', title: 'x', visibility: 'weird', icon: { url: 'javascript:alert(1)' }, ownerAvatarUrl: 'http://x' }]
    })!
    expect(tree.repos[0]).toMatchObject({ visibility: 'metadata' })
    expect(tree.repos[0]!.icon).toBeUndefined()
    expect(tree.repos[0]!.ownerAvatarUrl).toBeUndefined()
    expect(parseCheckout({ repo: { lineageId: 'L1', rootLineageId: 'L1' }, commit: { id: 'NOT AN ID', lineageId: 'L1' } })).toBeNull()
    expect(parseRepoLink({ upstream: { lineageId: 'L9', visibility: 'public' } })).toEqual({ upstream: { lineageId: 'L9', visibility: 'public' } })
    expect(parseRepoLink({ nothing: true })).toBeNull()
  })
})
