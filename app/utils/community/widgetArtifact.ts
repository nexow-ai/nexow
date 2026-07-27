import type { WidgetArtifact } from '~/types/profileFeed'
import type { WidgetMeta, WidgetVersion } from '~/widgets/db'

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

/** Reduce a (sanitized) widget artifact to the input that saveToLibrary /
 *  deployWidgetArtifact expect: the runnable versions + active pointer only, with
 *  the feed-only `versionCount`/`kind` fields dropped. Shared by "Add to library"
 *  and "Add to canvas" so both import exactly the same shape. */
export function libraryInputFromArtifact(artifact: WidgetArtifact): {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  meta?: WidgetMeta
} {
  const description = artifact.description?.trim() ?? ''
  const tags = (artifact.tags ?? []).filter((t) => typeof t === 'string' && t.trim())
  const meta: WidgetMeta | undefined = description || tags.length
    ? { description, category: artifact.category?.trim() || 'other', tags }
    : undefined
  return {
    title: artifact.title,
    versions: artifact.versions,
    activeVersionId: artifact.activeVersionId,
    ...(meta ? { meta } : {})
  }
}

/** Reduce a full library artifact to what a community post should carry: the
 *  active version's code only — prompts and provenance stripped, the same
 *  projection sanitize_widget_artifact applies server-side on feed reads — plus
 *  the version count and the reviewed discovery metadata. Returns null when
 *  there is no runnable active version (nothing to share). */
export function feedWidgetArtifact(artifact: WidgetArtifact): WidgetArtifact | null {
  const versions = artifact.versions ?? []
  const active = (artifact.activeVersionId
    ? versions.find((v) => v.id === artifact.activeVersionId)
    : undefined) ?? (versions.length === 1 ? versions[0] : undefined)
  if (!active?.code?.trim()) return null
  const description = artifact.description?.trim() ?? ''
  const tags = (artifact.tags ?? []).filter((t) => typeof t === 'string' && t.trim()).slice(0, 8)
  return {
    kind: 'widget',
    title: artifact.title,
    activeVersionId: active.id,
    versionCount: versions.length,
    versions: [{ id: active.id, prompt: '', code: active.code, createdAt: active.createdAt }],
    connectors: (artifact.connectors ?? []).slice(0, 20),
    ...(description ? { description } : {}),
    ...(artifact.category ? { category: artifact.category } : {}),
    ...(tags.length ? { tags } : {})
  }
}

/** Parse a widget artifact jsonb payload (feed or import RPC). */
export function parseWidgetArtifact(value: unknown): WidgetArtifact | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const a = value as Record<string, unknown>
  if (a.kind !== 'widget' || typeof a.title !== 'string' || !Array.isArray(a.versions)) return null
  return value as WidgetArtifact
}
