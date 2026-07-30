import type { WidgetArtifact } from '~/types/profileFeed'
import type { WidgetMeta, WidgetVersion, WidgetVersionProvenance } from '~/widgets/db'
import {
  ancestryForInstall,
  parsePublicHistory,
  publishableHistory,
  type PublicCommit
} from '~/widgets/history'
import { parseLineage, type WidgetLineage } from '~/widgets/lineage'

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
  lineage?: WidgetLineage
  ancestry?: PublicCommit[]
} {
  const description = artifact.description?.trim() ?? ''
  const tags = (artifact.tags ?? []).filter((t) => typeof t === 'string' && t.trim())
  const meta: WidgetMeta | undefined = description || tags.length
    ? { description, category: artifact.category?.trim() || 'other', tags }
    : undefined
  // The published history minus the commits arriving as real versions, so the one
  // runnable commit isn't listed twice — once as an ancestor, once as itself.
  const ancestry = ancestryForInstall(parsePublicHistory(artifact.history), artifact.versions ?? [])
  return {
    title: artifact.title,
    versions: artifact.versions,
    activeVersionId: artifact.activeVersionId,
    ...(meta ? { meta } : {}),
    ...(artifact.lineage ? { lineage: parseLineage(artifact.lineage) } : {}),
    ...(ancestry.length ? { ancestry } : {})
  }
}

/** Reduce a full library artifact to what a community post should carry: the
 *  active version's code only — prompts and spend stripped, the same projection
 *  sanitize_widget_artifact applies server-side on feed reads — plus the version
 *  count, the reviewed discovery metadata, and the widget's IDENTITY: its lineage
 *  and its public commit history.
 *
 *  Identity travels where the prompts do not. `lineage` + `history` are metadata
 *  (who, when, content hash, fork markers), so publishing them leaks nothing the
 *  author typed while making a shared widget traceable back to its inception by
 *  whoever ends up holding it — including the ATTRIBUTION on the one version that
 *  does travel, which used to be stripped along with the prompt and left an added
 *  widget looking authorless.
 *
 *  Returns null when there is no runnable active version (nothing to share). */
export function feedWidgetArtifact(artifact: WidgetArtifact): WidgetArtifact | null {
  const versions = artifact.versions ?? []
  const active = (artifact.activeVersionId
    ? versions.find((v) => v.id === artifact.activeVersionId)
    : undefined) ?? (versions.length === 1 ? versions[0] : undefined)
  if (!active?.code?.trim()) return null
  const description = artifact.description?.trim() ?? ''
  const tags = (artifact.tags ?? []).filter((t) => typeof t === 'string' && t.trim()).slice(0, 8)
  const history = publishableHistory(artifact.history, versions)
  return {
    kind: 'widget',
    title: artifact.title,
    activeVersionId: active.id,
    versionCount: Math.max(versions.length, history.length),
    versions: [{
      id: active.id,
      prompt: '',
      code: active.code,
      createdAt: active.createdAt,
      // Attribution rides along; the prompt and the usage do not.
      ...(active.provenance ? { provenance: publicProvenance(active.provenance) } : {})
    }],
    connectors: (artifact.connectors ?? []).slice(0, 20),
    ...(artifact.lineage ? { lineage: artifact.lineage } : {}),
    ...(history.length ? { history } : {}),
    ...(description ? { description } : {}),
    ...(artifact.category ? { category: artifact.category } : {}),
    ...(tags.length ? { tags } : {})
  }
}

/** A version stamp reduced to what may be published: who made it, of what kind, from
 *  which code. `mode` is dropped — whether the author used their own key or platform
 *  credits is their business, not the installer's. */
function publicProvenance(p: WidgetVersionProvenance): WidgetVersionProvenance {
  return {
    origin: p.origin,
    ...(p.authorId ? { authorId: p.authorId } : {}),
    ...(p.authorUsername ? { authorUsername: p.authorUsername } : {}),
    ...(p.codeHash ? { codeHash: p.codeHash } : {}),
    ...(p.model ? { model: p.model } : {}),
    ...(p.fork ? { fork: true } : {}),
    ...(p.upstream ? { upstream: p.upstream } : {})
  }
}

/** Parse a widget artifact jsonb payload (feed or import RPC). */
export function parseWidgetArtifact(value: unknown): WidgetArtifact | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const a = value as Record<string, unknown>
  if (a.kind !== 'widget' || typeof a.title !== 'string' || !Array.isArray(a.versions)) return null
  return value as WidgetArtifact
}
