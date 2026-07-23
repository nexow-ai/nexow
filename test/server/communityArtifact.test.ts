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

  it('passes non-widget artifacts through and nulls malformed widget payloads', () => {
    expect(sanitizePostArtifact('text', null)).toBeNull()
    expect(sanitizePostArtifact('text', { any: 'thing' })).toEqual({ any: 'thing' })
    expect(sanitizePostArtifact('widget', 'not-an-object')).toBeNull()
    expect(sanitizePostArtifact('widget', ['array'])).toBeNull()
  })
})
