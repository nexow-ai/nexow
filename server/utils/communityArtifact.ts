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
  return {
    kind: 'widget',
    title: typeof a.title === 'string' ? a.title : '',
    activeVersionId: activeId,
    versionCount: versions.length,
    versions: active
      ? [{ id: active.id, code: active.code, createdAt: active.createdAt, prompt: '' }]
      : []
  }
}
