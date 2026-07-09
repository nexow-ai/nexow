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
})
