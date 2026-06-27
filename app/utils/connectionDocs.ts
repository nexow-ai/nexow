// Loader for the connection docs under app/assets/connections/docs/**. Two
// consumers: the connector detail UI (renders the full markdown) and the widget
// codegen context (injects only a SHORT brief for connected venues — see the
// hard cap below; the deep v20 reference tree is ~600KB and must never be sent
// to the model wholesale).
//
// The glob is LAZY (no `eager`) so each doc is a separate chunk fetched on demand
// — opening a venue detail, or assembling a generation prompt, pulls only what it
// needs. This is a Vite feature and works fine in the ssr:false SPA.

const modules = import.meta.glob('../assets/connections/docs/**/*.md', {
  query: '?raw',
  import: 'default'
}) as Record<string, () => Promise<string>>

/** Resolve a path given relative to the docs/ root, e.g. 'oanda/OANDA.md'. */
function resolveKey(relPath: string): string | undefined {
  const suffix = `/docs/${relPath.replace(/^\/+/, '')}`
  return Object.keys(modules).find((k) => k.endsWith(suffix))
}

/** Every doc path under docs/, in 'oanda/OANDA.md' form. Used to build the codegen
 *  doc index (which deep references the model may pull via the get_venue_doc tool).
 *  Counterpart to listServerDocs() in server/utils/connectionDocs.ts. */
export function listDocs(): string[] {
  const marker = '/docs/'
  return Object.keys(modules)
    .map((k) => k.slice(k.indexOf(marker) + marker.length))
    .sort()
}

/** Load a doc by its path under docs/ (e.g. 'oanda/OANDA.md'). null if missing. */
export async function loadDoc(relPath: string): Promise<string | null> {
  const key = resolveKey(relPath)
  if (!key) return null
  return modules[key]!()
}

/**
 * Load a doc trimmed to `maxChars`, for injection into the codegen prompt. Keeps
 * the per-venue context small and predictable. Returns null if the doc is absent.
 */
export async function loadBrief(relPath: string, maxChars = 3000): Promise<string | null> {
  const text = await loadDoc(relPath)
  if (text == null) return null
  const trimmed = text.trim()
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars)}\n…(truncated)` : trimmed
}
