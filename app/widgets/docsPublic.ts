// A PUBLISHED widget's docs — what the marketplace listing, a community post and the
// server-rendered listing page show under "Docs".
//
// Two sources, one answer:
//   - an artifact that carries the product (free, owned, compiled — compiled keeps its files):
//     the running version's tree;
//   - a paywalled listing's preview (~asset_locked_preview): no code, but the docs travel on
//     purpose — `docs.files`, holding only README.md, docs/*.md and the pointers of the
//     pictures/videos they embed. Docs are the pitch; the code stays locked.
//
// The tree is returned whole (not just the markdown) because the docs' `assets/…` pictures
// resolve against it (~/widgets/docsMedia).

// A LEAF on purpose: the server-rendered listing route imports it, so it must not drag the
// artifact toolkit (~/utils/community/widgetArtifact) and its graph into the Worker. The one
// rule it needs from there — which version an artifact runs — is restated in runningFiles.

import { docFiles, strayDocFiles } from '~/widgets/docs'
import { normalizeFiles, versionFiles, type WidgetFile } from '~/widgets/files'

interface VersionShape { id?: unknown; code?: unknown; files?: unknown }

/** The running version's tree: the active one, or the only one (resolveActiveWidgetVersion). */
function runningFiles(p: Record<string, unknown>): WidgetFile[] | null {
  const versions = Array.isArray(p.versions) ? (p.versions as VersionShape[]) : []
  let active = versions.find((v) => v && v.id === p.activeVersionId)
  if (!active && versions.length === 1) active = versions[0]
  if (!active || typeof active.code !== 'string' || !active.code.trim()) return null
  const files = Array.isArray(active.files)
    ? (active.files as unknown[]).filter((f): f is WidgetFile =>
        !!f && typeof f === 'object' && typeof (f as WidgetFile).path === 'string' && typeof (f as WidgetFile).code === 'string')
    : undefined
  return versionFiles({ code: active.code, files })
}

function lockedDocs(preview: Record<string, unknown>): WidgetFile[] | null {
  const docs = preview.docs as { files?: unknown } | undefined
  if (!docs || !Array.isArray(docs.files)) return null
  const files = normalizeFiles(
    docs.files.filter((f): f is WidgetFile =>
      !!f && typeof f === 'object' && typeof (f as WidgetFile).path === 'string' && typeof (f as WidgetFile).code === 'string')
  )
  return files.length ? files : null
}

/** The tree a published widget's docs read from, or null when it has no docs to show. */
export function publishedDocsTree(preview: unknown): WidgetFile[] | null {
  if (!preview || typeof preview !== 'object') return null
  const p = preview as Record<string, unknown>
  const tree = p.locked === true ? lockedDocs(p) : runningFiles(p)
  if (!tree) return null
  return docFiles(tree).length || strayDocFiles(tree).length ? tree : null
}

/** README.md's text, for a page description / search snippet — markdown stripped to prose. */
export function readmeExcerpt(tree: readonly WidgetFile[] | null, max = 300): string {
  const readme = tree?.find((f) => f.path === 'README.md')?.code ?? ''
  const prose = readme
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+.*$/gm, ' ')
    .replace(/[*_`>#|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return prose.length > max ? `${prose.slice(0, max - 1).trimEnd()}…` : prose
}

/**
 * Only the docs of a tree: its pages and the asset pointers they embed — never code. What a
 * public page ships when all it shows is the docs (the server-rendered listing page), so a
 * free widget's modules don't ride along in its HTML for nothing.
 */
export function docsOnlyTree(tree: readonly WidgetFile[] | null): WidgetFile[] | null {
  if (!tree) return null
  const pages = [...docFiles(tree), ...strayDocFiles(tree)]
  if (!pages.length) return null
  const text = pages.map((p) => p.code).join('\n')
  const pointers = tree.filter((f) => f.path.startsWith('assets/') && f.path.endsWith('.json') && text.includes(f.path.slice(0, -'.json'.length)))
  return [...pages, ...pointers]
}
