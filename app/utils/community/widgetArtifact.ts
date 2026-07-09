import type { WidgetArtifact } from '~/types/profileFeed'
import type { WidgetVersion } from '~/widgets/db'

/** Version count for display — sanitized feed payloads may carry `versionCount`
 *  without the full history array. */
export function artifactVersionCount(artifact: WidgetArtifact): number {
  if (typeof artifact.versionCount === 'number' && artifact.versionCount > 0) {
    return artifact.versionCount
  }
  return artifact.versions?.length ?? 0
}

/** Resolve the published widget code to run in the community preview sandbox. */
export function resolveActiveWidgetCode(artifact: WidgetArtifact): string | null {
  const versions = artifact.versions ?? []
  const activeId = artifact.activeVersionId
  let active: WidgetVersion | undefined
  if (activeId) active = versions.find((v) => v.id === activeId)
  if (!active && versions.length === 1) active = versions[0]
  const code = active?.code?.trim()
  return code || null
}

/** Parse a widget artifact jsonb payload (feed or import RPC). */
export function parseWidgetArtifact(value: unknown): WidgetArtifact | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const a = value as Record<string, unknown>
  if (a.kind !== 'widget' || typeof a.title !== 'string' || !Array.isArray(a.versions)) return null
  return value as WidgetArtifact
}
