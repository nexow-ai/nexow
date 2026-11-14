// Public payloads must never leak a widget artifact's full version history or
// prompts — only the active version's runnable code. Mirrors the jsonb shape the
// community_feed RPC builds (0022_community_widget_preview.sql) so feed and
// server endpoints stay interchangeable for consumers.
//
// "Runnable" means the whole TREE (0146): a multi-file widget's entry imports its
// libs, so the active version's `files` travel with its `code` — dropping them is
// what made every multi-file post fail on the permalink with "index.js imports
// ./lib/x.js but there is no lib/x.js". The stored artifact was already sanitized
// at rest (0065 + sanitize_widget_artifact); this pass only narrows it to the
// active version, so the extra keys below are ones the community feed already
// serves: the still, the demo candles, the lineage, and the listing stamps the
// install path and the paywall read.

import { ENTRY_PATH, MAX_FILES, MAX_TREE_CHARS, normalizeFiles, type WidgetFile } from '~/widgets/files'

type ArtifactVersion = { id?: unknown, code?: unknown, createdAt?: unknown, files?: unknown }

/** Same cap as sanitize_widget_artifact's `left(thumbnail, 200000)` — but dropped
 *  whole rather than cut, since half a data URL is not a picture. */
const MAX_THUMBNAIL_CHARS = 200_000

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** The active version's tree, or null for a single-file widget (whose `code` is the
 *  whole program) and for a tree the SQL sanitizer would refuse: too many files, too
 *  big, or no entry module. Paths go through the same validator the sandbox uses. */
function activeTree(files: unknown): WidgetFile[] | null {
  if (!Array.isArray(files)) return null
  const tree = normalizeFiles(
    files.filter((f): f is WidgetFile => isPlainObject(f) && typeof f.path === 'string' && typeof f.code === 'string')
  )
  if (tree.length < 2 || tree.length > MAX_FILES || tree[0]?.path !== ENTRY_PATH) return null
  if (tree.reduce((n, f) => n + f.code.length, 0) > MAX_TREE_CHARS) return null
  return tree
}

/** A screen / workspace listing's picture (0213): an image data URL within the cap, else none. */
function listingThumbnail(value: unknown): string | null {
  return typeof value === 'string'
    && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
    && value.length <= MAX_THUMBNAIL_CHARS
    ? value
    : null
}

export function sanitizePostArtifact(kind: string | null, artifact: unknown): unknown | null {
  // A screen / workspace post carries its marketplace preview as-is (boxes and counts,
  // re-parsed by the reader), plus the picture its publisher shipped — which must be an
  // image and nothing else, or it is dropped whole.
  if ((kind === 'screen' || kind === 'workspace') && isPlainObject(artifact) && 'thumbnail' in artifact) {
    const { thumbnail, ...rest } = artifact
    const picture = listingThumbnail(thumbnail)
    return picture ? { ...rest, thumbnail: picture } : rest
  }
  if (kind !== 'widget') return artifact ?? null
  if (!isPlainObject(artifact)) return null
  const a = artifact
  const versions = Array.isArray(a.versions) ? a.versions as ArtifactVersion[] : []
  const activeId = typeof a.activeVersionId === 'string' ? a.activeVersionId : null
  const active = versions.find((v) => typeof v?.id === 'string' && v.id === activeId)
    ?? (versions.length === 1 ? versions[0] : undefined)
  const files = active ? activeTree(active.files) : null
  const connectors = Array.isArray(a.connectors)
    ? (a.connectors as unknown[]).filter((c): c is string => typeof c === 'string').slice(0, 20)
    : null
  const thumbnail = typeof a.thumbnail === 'string'
    && a.thumbnail.startsWith('data:image/')
    && a.thumbnail.length <= MAX_THUMBNAIL_CHARS
    ? a.thumbnail
    : null
  return {
    kind: 'widget',
    title: typeof a.title === 'string' ? a.title : '',
    activeVersionId: activeId,
    // The stored count when the at-rest pass already narrowed the rail.
    versionCount: Math.max(versions.length, typeof a.versionCount === 'number' ? a.versionCount : 0),
    versions: active
      ? [{
          id: active.id,
          code: active.code,
          ...(files ? { files } : {}),
          createdAt: active.createdAt,
          prompt: '',
          // Who committed it and which commit it is (0192): already whitelisted at rest by
          // sanitize_widget_provenance, and what keeps a permalink install in the version tree.
          ...(isPlainObject((active as { provenance?: unknown }).provenance)
            ? { provenance: (active as { provenance: unknown }).provenance }
            : {})
        }]
      : [],
    ...(connectors ? { connectors } : {}),
    // Discovery metadata (AI-completed, human-reviewed at publication) — capped
    // exactly like the SQL twin so both writers produce the same public shape.
    description: typeof a.description === 'string' ? a.description.slice(0, 280) : '',
    category: typeof a.category === 'string' ? a.category.slice(0, 24) : '',
    tags: Array.isArray(a.tags)
      ? (a.tags as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 8).map((t) => t.slice(0, 24))
      : [],
    // What a reader's preview needs to look like the widget before (and without)
    // the author's connectors. All three are re-validated client-side
    // (parseWidgetArtifact / parseWidgetDemoData / parseLineage).
    ...(thumbnail ? { thumbnail } : {}),
    ...(isPlainObject(a.demo) ? { demo: a.demo } : {}),
    ...(isPlainObject(a.lineage) ? { lineage: a.lineage } : {}),
    // The widget's icon (0192, sanitize_widget_icon at rest; parseWidgetIcon on read).
    ...(isPlainObject(a.icon) ? { icon: a.icon } : {}),
    // Listing stamps (0104): a locked preview's `versions` is already empty at rest;
    // these let the card route Save / Fork through the gated install RPC.
    ...(typeof a.assetId === 'string' ? { assetId: a.assetId } : {}),
    ...(typeof a.rootId === 'string' ? { rootId: a.rootId } : {}),
    ...(a.locked === true ? { locked: true } : {}),
    ...(typeof a.priceUsdc === 'number' && Number.isFinite(a.priceUsdc) && a.priceUsdc > 0
      ? { priceUsdc: a.priceUsdc }
      : {})
  }
}
