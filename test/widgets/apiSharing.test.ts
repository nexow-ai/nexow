// @vitest-environment node
//
// Sharing a HYBRID widget — one that carries a declared HTTP API — through the
// marketplace and the community feed.
//
// The whole feature rests on one identity decision, and this is where it is
// pinned down: a widget API is keyed on LINEAGE.
//
//   INSTALL keeps the lineage, so an installed copy resolves the AUTHOR'S live
//   endpoints. That is the point of the feature — someone with no OANDA key of
//   their own reads the author's published slice.
//
//   FORK mints a new lineage, so a fork resolves NOTHING. Also the point: a fork
//   is a different widget, and it must not inherit reach into the original
//   author's credentials just because it inherited their code.
//
// And one privacy decision: the spec that travels must not name the author's
// vault rows.

import { describe, it, expect } from 'vitest'
import { stripApiConnections } from '~/widgets/apiPublish'
import { copiedLineage, forkedLineage, newLineage } from '~/widgets/lineage'
import { feedWidgetArtifact, publishWidgetArtifact } from '~/utils/community/widgetArtifact'
import { applyLibraryHistoryPatch } from '~/widgets/db/libraryMerge'
import type { LibraryEntry } from '~/widgets/db'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type { WidgetArtifact } from '~/types/profileFeed'

const SPEC: WidgetApiSpec = {
  version: 1,
  controllers: [{
    name: 'quotes',
    endpoints: [{
      name: 'latest',
      method: 'GET',
      auth: 'public',
      params: [{ name: 'symbol', type: 'string', required: true, enum: ['EUR_USD'] }],
      steps: [
        {
          op: 'venue', as: 'c', method: 'history', venue: 'oanda',
          // The author's vault row. Must not travel.
          connection: 'conn-of-alice',
          params: { symbol: { $ref: 'input.symbol' } }
        },
        { op: 'transform', as: 'out', from: { $ref: 'steps.c' }, pipeline: [{ op: 'limit', count: 10 }] }
      ]
    }]
  }]
}

function artifact(over: Partial<WidgetArtifact> = {}): WidgetArtifact {
  return {
    kind: 'widget',
    title: 'Quotes',
    activeVersionId: 'v1',
    versions: [{ id: 'v1', prompt: 'p', code: 'export function render(){}', createdAt: 1 }],
    api: SPEC,
    lineage: newLineage('lin-alice', 1, { authorId: 'alice', authorUsername: 'alice' }),
    ...over
  } as WidgetArtifact
}

// publishWidgetArtifact takes the LOCAL record (its `chat` is the live thread), while
// `artifact()` above builds the wire shape. Neither fixture carries a conversation, so
// the two differ only in the type of a key that is never set.
type PublishInput = Omit<WidgetArtifact, 'chat'>
const source = (over: Partial<WidgetArtifact> = {}): PublishInput => artifact(over)

describe('stripApiConnections', () => {
  it('removes the connection id from every venue step', () => {
    const stripped = stripApiConnections(SPEC)
    const step = stripped.controllers[0]!.endpoints[0]!.steps[0] as { connection?: string }
    expect(step).not.toHaveProperty('connection')
  })

  it('changes nothing else — the shape is what makes the widget useful', () => {
    const stripped = stripApiConnections(SPEC)
    const endpoint = stripped.controllers[0]!.endpoints[0]!
    expect(endpoint.name).toBe('latest')
    expect(endpoint.auth).toBe('public')
    expect(endpoint.params).toEqual(SPEC.controllers[0]!.endpoints[0]!.params)
    expect(endpoint.steps).toHaveLength(2)
    expect(endpoint.steps[1]).toEqual(SPEC.controllers[0]!.endpoints[0]!.steps[1])
  })

  it('does not mutate the spec it was given', () => {
    stripApiConnections(SPEC)
    const original = SPEC.controllers[0]!.endpoints[0]!.steps[0] as { connection?: string }
    expect(original.connection).toBe('conn-of-alice')
  })

  it('is total over a spec with no venue steps', () => {
    const plain: WidgetApiSpec = {
      version: 1,
      controllers: [{
        name: 'meta',
        endpoints: [{
          name: 'ping', method: 'GET', auth: 'public',
          steps: [{ op: 'transform', as: 'o', from: { ok: true }, pipeline: [] }]
        }]
      }]
    }
    expect(stripApiConnections(plain)).toEqual(plain)
    expect(stripApiConnections({ version: 1, controllers: [] })).toEqual({ version: 1, controllers: [] })
  })
})

describe('a shared artifact carries the spec but not the credentials', () => {
  it('publishes the API shape', () => {
    const shared = feedWidgetArtifact(artifact())
    expect(shared?.api).toBeDefined()
    expect(shared!.api!.controllers[0]!.endpoints[0]!.name).toBe('latest')
  })

  it('NEVER publishes a connection id', () => {
    const shared = feedWidgetArtifact(artifact())
    expect(JSON.stringify(shared)).not.toContain('conn-of-alice')
  })

  it('omits the key entirely for a widget with no API', () => {
    const shared = feedWidgetArtifact(artifact({ api: undefined }))
    expect(shared).not.toHaveProperty('api')
  })

  // A compiled publication withholds the source, and a spec is authored design of the
  // same kind — an endpoint list says what the widget does in enough detail to
  // reimplement it. Enforced again by sanitize_widget_api (0149); this is the half
  // that keeps the publish dialog's preview honest about what will leave.
  it('a COMPILED publish carries no API at all', () => {
    const compiled = publishWidgetArtifact(source(), { versions: 'latest', chat: false, compiled: true })
    expect(compiled).not.toHaveProperty('api')
    expect(JSON.stringify(compiled)).not.toContain('oanda')
  })

  it('a normal publish still carries it', () => {
    const published = publishWidgetArtifact(source(), { versions: 'latest', chat: false })
    expect(published?.api?.controllers[0]!.endpoints[0]!.name).toBe('latest')
    expect(JSON.stringify(published)).not.toContain('conn-of-alice')
  })
})

describe('lineage decides whose API an installed copy reaches', () => {
  const origin = newLineage('lin-alice', 1, { authorId: 'alice', authorUsername: 'alice' })

  it('an INSTALL keeps the lineage, so it resolves the author\'s endpoints', () => {
    const installed = copiedLineage(origin, { source: 'marketplace', at: 2, authorId: 'bob' })
    expect(installed.id).toBe(origin.id)
    // This is what makes a keyed widget usable by someone with no key.
    expect(installed.originAuthorUsername).toBe('alice')
  })

  it('a FORK mints a new lineage, so it resolves NOTHING', () => {
    const forked = forkedLineage(origin, 'lin-bob', 3, { authorId: 'bob' }, { atVersion: 0 })
    expect(forked.id).not.toBe(origin.id)
    expect(forked.forkedFrom?.lineageId).toBe(origin.id)
    // The safety property: inheriting the code must not inherit reach into
    // Alice's broker. Bob's fork has to publish its own API, on his own keys.
    expect(forked.id).toBe('lin-bob')
  })

  it('a fork still remembers where it came from, for attribution', () => {
    const forked = forkedLineage(origin, 'lin-bob', 3, { authorId: 'bob', authorUsername: 'bob' }, { atVersion: 0 })
    expect(forked.originAuthorUsername).toBe('alice')
    expect(forked.forkedFrom?.authorUsername).toBe('bob')
  })
})

// ---------------------------------------------------------------------------
// Closing a widget must not lose its API.
//
// Archiving dedupes on active code, and a dedupe MERGES (see libraryMerge.ts —
// this is the same trap that once destroyed a widget's conversation on the
// ordinary act of closing it). The spec follows `versions` rather than `meta`:
// adopted when the entry has none, or when the incoming one declares strictly
// more endpoints. Otherwise the entry a close lands on — written after the last
// build — would silently outrank a spec its author wrote afterwards.
// ---------------------------------------------------------------------------

describe('archiving folds the API into the library entry', () => {
  const entry = (api?: WidgetApiSpec): LibraryEntry => ({
    id: 'e1',
    title: 'FX',
    versions: [{ id: 'v1', code: 'x', createdAt: 1, prompt: '' }],
    activeVersionId: 'v1',
    createdAt: 1,
    updatedAt: 1,
    ...(api ? { api } : {})
  })

  const withEndpoints = (n: number): WidgetApiSpec => ({
    version: 1,
    controllers: [{
      name: 'quotes',
      endpoints: Array.from({ length: n }, (_, i) => ({
        name: `e${i}`, method: 'GET' as const, auth: 'public' as const,
        steps: [{ op: 'transform' as const, as: 'o', from: { ok: true }, pipeline: [] }]
      }))
    }]
  })

  it('adopts the spec when the entry has none', () => {
    const merged = applyLibraryHistoryPatch(entry(), { api: withEndpoints(1) })
    expect(merged?.api?.controllers[0]!.endpoints).toHaveLength(1)
  })

  it('adopts a spec that declares more endpoints than the entry already had', () => {
    const merged = applyLibraryHistoryPatch(entry(withEndpoints(1)), { api: withEndpoints(3) })
    expect(merged?.api?.controllers[0]!.endpoints).toHaveLength(3)
  })

  it('a smaller spec never truncates the one already archived', () => {
    const merged = applyLibraryHistoryPatch(entry(withEndpoints(3)), { api: withEndpoints(1) })
    // Null means "nothing to write" — the entry keeps its three endpoints and neither
    // backend replicates a no-op.
    expect(merged).toBeNull()
  })

  it('counts endpoints across every controller, not just the first', () => {
    const split: WidgetApiSpec = {
      version: 1,
      controllers: [
        { name: 'a', endpoints: withEndpoints(1).controllers[0]!.endpoints },
        { name: 'b', endpoints: withEndpoints(1).controllers[0]!.endpoints }
      ]
    }
    // Two endpoints in total beats one, even though no single controller does.
    expect(applyLibraryHistoryPatch(entry(withEndpoints(1)), { api: split })?.api).toEqual(split)
  })
})
