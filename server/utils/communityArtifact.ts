// Public payloads must never leak a widget artifact's full version history or
// prompts — only the active version's runnable code. Mirrors the jsonb shape the
// community_feed RPC builds (0022_community_widget_preview.sql) so feed and
// server endpoints stay interchangeable for consumers.

type ArtifactVersion = { id?: unknown, code?: unknown, createdAt?: unknown }

export function sanitizePostArtifact(kind: string | null, artifact: unknown): unknown | null {
  if (kind !== 'widget') return artifact ?? null
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) return null
  const a = artifact as Record<string, unknown>
  const versions = Array.isArray(a.versions) ? a.versions as ArtifactVersion[] : []
  const activeId = typeof a.activeVersionId === 'string' ? a.activeVersionId : null
  const active = versions.find((v) => typeof v?.id === 'string' && v.id === activeId)
    ?? (versions.length === 1 ? versions[0] : undefined)
  const connectors = Array.isArray(a.connectors)
    ? (a.connectors as unknown[]).filter((c): c is string => typeof c === 'string').slice(0, 20)
    : null
  return {
    kind: 'widget',
    title: typeof a.title === 'string' ? a.title : '',
    activeVersionId: activeId,
    versionCount: versions.length,
    versions: active
      ? [{ id: active.id, code: active.code, createdAt: active.createdAt, prompt: '' }]
      : [],
    ...(connectors ? { connectors } : {}),
    // Discovery metadata (AI-completed, human-reviewed at publication) — capped
    // exactly like the SQL twin so both writers produce the same public shape.
    description: typeof a.description === 'string' ? a.description.slice(0, 280) : '',
    category: typeof a.category === 'string' ? a.category.slice(0, 24) : '',
    tags: Array.isArray(a.tags)
      ? (a.tags as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 8).map((t) => t.slice(0, 24))
      : []
  }
}
