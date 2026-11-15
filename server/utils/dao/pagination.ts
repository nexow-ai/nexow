// Optional cursor pagination for native readers; the legacy web array stays intact.
export interface DaoProposalCursor { at: string; id: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Preserve PostgreSQL microseconds instead of rounding through JS Date.
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

export function encodeDaoProposalCursor(row: { created_at: string; id: string }): string {
  return btoa(JSON.stringify({ at: row.created_at, id: row.id })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodeDaoProposalCursor(raw: unknown): DaoProposalCursor | null {
  if (raw == null || raw === '') return null
  if (typeof raw !== 'string' || raw.length > 320 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error('Invalid DAO cursor')
  try {
    const decoded = JSON.parse(atob(raw.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>
    if (typeof decoded.at !== 'string' || !STAMP.test(decoded.at) || !Number.isFinite(Date.parse(decoded.at))
      || typeof decoded.id !== 'string' || !UUID.test(decoded.id)) throw new Error()
    return { at: decoded.at, id: decoded.id.toLowerCase() }
  } catch { throw new Error('Invalid DAO cursor') }
}

export function daoCursorPredicate(cursor: DaoProposalCursor): string {
  return `created_at.lt.${cursor.at},and(created_at.eq.${cursor.at},id.lt.${cursor.id})`
}
