import { describe, it, expect } from 'vitest'
import {
  artifactVersionCount,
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
})
