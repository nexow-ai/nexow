import { describe, it, expect } from 'vitest'
import {
  artifactVersionCount,
  feedWidgetArtifact,
  libraryInputFromArtifact,
  parseWidgetArtifact,
  resolveActiveWidgetCode
} from '~/utils/community/widgetArtifact'
import type { WidgetArtifact } from '~/types/profileFeed'

const sample: WidgetArtifact = {
  kind: 'widget',
  title: 'Bitcoin Price',
  activeVersionId: 'v2',
  versionCount: 3,
  versions: [
    { id: 'v1', prompt: 'old', code: 'export function render(){}', createdAt: 1 },
    { id: 'v2', prompt: 'new', code: 'export async function render(ctx){ ctx.mount.innerHTML = "live" }', createdAt: 2 }
  ]
}

describe('widgetArtifact', () => {
  it('resolveActiveWidgetCode returns the active version code', () => {
    expect(resolveActiveWidgetCode(sample)).toContain('ctx.mount.innerHTML')
  })

  it('artifactVersionCount prefers versionCount from sanitized feed', () => {
    expect(artifactVersionCount(sample)).toBe(3)
    expect(artifactVersionCount({ ...sample, versionCount: undefined })).toBe(2)
  })

  it('parseWidgetArtifact rejects invalid payloads', () => {
    expect(parseWidgetArtifact(null)).toBeNull()
    expect(parseWidgetArtifact({ kind: 'widget', title: 'x' })).toBeNull()
    expect(parseWidgetArtifact(sample)?.title).toBe('Bitcoin Price')
  })

  // The feed + community_widget_import RPC now emit a sanitized artifact: only the
  // active version, its prompt blanked, history dropped (but versionCount kept).
  const sanitized: WidgetArtifact = {
    kind: 'widget',
    title: 'Bitcoin Price',
    activeVersionId: 'v2',
    versionCount: 3,
    versions: [{ id: 'v2', prompt: '', code: 'export async function render(ctx){ ctx.mount.innerHTML = "live" }', createdAt: 2 }]
  }

  it('resolves runnable code from a sanitized single-version payload', () => {
    expect(resolveActiveWidgetCode(sanitized)).toContain('ctx.mount.innerHTML')
  })

  it('reports the pre-sanitization version count for a sanitized payload', () => {
    expect(artifactVersionCount(sanitized)).toBe(3)
  })

  it('a sanitized payload carries no prompts or non-active history', () => {
    const parsed = parseWidgetArtifact(sanitized)
    expect(parsed?.versions).toHaveLength(1)
    expect(parsed?.versions.every((v) => v.prompt === '')).toBe(true)
  })

  // libraryInputFromArtifact is what both "Add to library" and "Add to canvas"
  // feed into saveToLibrary / deployWidgetArtifact — the import contract.
  it('libraryInputFromArtifact keeps only the runnable fields', () => {
    const input = libraryInputFromArtifact(sanitized)
    expect(input).toEqual({
      title: 'Bitcoin Price',
      activeVersionId: 'v2',
      versions: sanitized.versions
    })
    // Feed-only fields never travel into the local library / canvas copy.
    expect(input).not.toHaveProperty('versionCount')
    expect(input).not.toHaveProperty('kind')
  })

  it('libraryInputFromArtifact imports active-only code with prompts stripped', () => {
    const input = libraryInputFromArtifact(sanitized)
    expect(input.versions).toHaveLength(1)
    expect(input.versions[0]!.id).toBe('v2')
    expect(input.versions.every((v) => v.prompt === '')).toBe(true)
  })

  // ---- traceability round trip -------------------------------------------
  // A published widget must arrive carrying the record of everyone who made it, and
  // an id that ties it back to its inception — while the author's prompts and spend
  // stay home. Before this, an added widget was authorless and historyless: exactly
  // one code blob, indistinguishable from something the installer had just built.
  const traceable: WidgetArtifact = {
    kind: 'widget',
    title: 'Bitcoin Price',
    activeVersionId: 'v2',
    lineage: {
      id: 'lin-1',
      createdAt: 1,
      originAuthorId: 'alice-id',
      originAuthorUsername: 'alice'
    },
    versions: [
      {
        id: 'v1',
        prompt: 'my private first prompt',
        code: 'old',
        createdAt: 1,
        usage: { inputTokens: 900, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
        provenance: { origin: 'ai', codeHash: 'h1', authorId: 'alice-id', authorUsername: 'alice', mode: 'private' }
      },
      {
        id: 'v2',
        prompt: 'my private second prompt',
        code: 'export async function render(ctx){ ctx.mount.innerHTML = "live" }',
        createdAt: 2,
        provenance: { origin: 'ai', codeHash: 'h2', authorId: 'bob-id', authorUsername: 'bob', fork: true, mode: 'platform' }
      }
    ]
  }

  it('publishes the commit record and the identity, but never the prompts or spend', () => {
    const published = feedWidgetArtifact(traceable)!

    expect(published.lineage?.id).toBe('lin-1')
    expect(published.history?.map((c) => c.authorUsername)).toEqual(['alice', 'bob'])
    expect(published.history?.[1]!.fork).toBe(true)
    // The one version that travels keeps its attribution — it used to be stripped
    // along with the prompt, which is what made an added widget authorless.
    expect(published.versions[0]!.provenance?.authorUsername).toBe('bob')

    const wire = JSON.stringify(published)
    expect(wire).not.toContain('my private first prompt')
    expect(wire).not.toContain('my private second prompt')
    expect(wire).not.toContain('900')
    // Whether the author used their own key or platform credits is their business.
    expect(published.versions[0]!.provenance?.mode).toBeUndefined()
  })

  it('counts the whole history, not just the versions that travelled', () => {
    expect(artifactVersionCount(feedWidgetArtifact(traceable)!)).toBe(2)
  })

  it('installs with the lineage intact and the older commits as ancestry', () => {
    const input = libraryInputFromArtifact(feedWidgetArtifact(traceable)!)

    // Same widget, somewhere else: the id is preserved, so this copy is traceable
    // back to the original by anyone holding either of them.
    expect(input.lineage?.id).toBe('lin-1')
    expect(input.lineage?.originAuthorUsername).toBe('alice')
    // The commit whose code travelled is a real version; the one before it survives
    // as ancestry — attributable, and honestly marked as code this device lacks.
    expect(input.versions).toHaveLength(1)
    expect(input.ancestry?.map((c) => c.codeHash)).toEqual(['h1'])
    expect(input.ancestry?.[0]!.authorUsername).toBe('alice')
  })

  it('carries nothing when the publisher had no traceability to carry', () => {
    const input = libraryInputFromArtifact(sanitized)
    expect(input.lineage).toBeUndefined()
    expect(input.ancestry).toBeUndefined()
  })

  // A forged payload must not be able to hand a widget an identity that looks real.
  it('refuses a lineage with no usable id', () => {
    const forged = { ...traceable, lineage: { createdAt: 1 } as never }
    expect(libraryInputFromArtifact(feedWidgetArtifact(forged)!).lineage).toBeUndefined()
  })

  // ---- the declared API round trip ---------------------------------------
  //
  // A hybrid widget is code AND the endpoints it serves, so publishing only the code
  // hands over half a widget: the installed copy's API tab was empty, and the spec its
  // author had spent a conversation writing existed nowhere the new holder could see.
  //
  // What travels is the SHAPE. It is a draft on arrival and serves nobody: an endpoint
  // goes live only when planApiPublish writes rows for whoever publishes it, under
  // their username and against their own connections.
  //
  // The PUBLISH half of this story lives in test/widgets/apiSharing.test.ts, together
  // with the lineage rules that decide whose endpoints a copy reaches. What is pinned
  // here is the import contract this file owns: what libraryInputFromArtifact hands to
  // saveToLibrary and deployWidgetArtifact.
  const withApi: WidgetArtifact = {
    ...traceable,
    api: {
      version: 1,
      slug: 'fx',
      title: 'FX quotes',
      controllers: [
        {
          name: 'quotes',
          endpoints: [
            {
              name: 'latest',
              method: 'GET',
              auth: 'public',
              steps: [
                // The id of a row in ALICE'S vault. It is the one thing that must not travel.
                { op: 'venue', as: 'c', venue: 'oanda', method: 'history', connection: 'alice-vault-row' },
                { op: 'transform', as: 'out', from: { $ref: 'steps.0' }, pipeline: [{ op: 'limit', count: 10 }] }
              ]
            }
          ]
        }
      ]
    }
  }

  it('installs the API as an unbound draft', () => {
    const input = libraryInputFromArtifact(feedWidgetArtifact(withApi)!)
    const steps = input.api?.controllers[0]!.endpoints[0]!.steps

    expect(input.api?.controllers[0]!.endpoints[0]!.name).toBe('latest')
    // Stripped again on the way in. A draft pre-bound to a stranger's vault rows would
    // meet its new owner as "that oanda connection is not one of yours" against ids
    // they never picked; arriving unbound, the publish dialog asks them to choose.
    expect(steps?.[0]).not.toHaveProperty('connection')
  })

  it('carries no api key when the widget declares none', () => {
    expect(feedWidgetArtifact(traceable)!).not.toHaveProperty('api')
    expect(libraryInputFromArtifact(feedWidgetArtifact(traceable)!)).not.toHaveProperty('api')
  })
})
