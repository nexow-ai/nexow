// Server-side reader for the connection docs tree (app/assets/connections/docs/**),
// exposed to Nitro as a bundled server asset (see `serverAssets` in nuxt.config:
// baseName 'connection-docs'). This is the backend counterpart to the client-only
// Vite glob in app/utils/connectionDocs.ts.
//
// Why a backend copy of the loader: platform-mode codegen runs ON the server, so a
// future retrieval loop can pull deep API references (the ~600KB OANDA v20 tree)
// the browser never bundles. The two loaders share one source of truth on disk —
// only the read mechanism differs (Vite glob in the client, Nitro storage here).

import { briefText } from '../../app/codegen/brief'

const docs = () => useStorage('assets:connection-docs')

// unstorage keys are ':'-separated; callers pass a docs/-relative POSIX path like
// 'oanda/OANDA.md'. Normalize both directions so callers never see storage keys.
function toKey(relPath: string): string {
  return relPath.replace(/^\/+/, '').replace(/\//g, ':')
}
function toPath(key: string): string {
  return key.replace(/:/g, '/')
}

/** Load a doc by its path under docs/ (e.g. 'oanda/OANDA.md'). null if missing. */
export async function loadServerDoc(relPath: string): Promise<string | null> {
  const item = await docs().getItem(toKey(relPath))
  if (item == null) return null
  return typeof item === 'string' ? item : String(item)
}

/**
 * Load a doc trimmed to `maxChars`, for injection into the codegen prompt. Mirrors
 * loadBrief() in the client loader so platform and private modes cap context the
 * same way. Returns null if the doc is absent.
 */
export async function loadServerBrief(relPath: string, maxChars = 3000): Promise<string | null> {
  const text = await loadServerDoc(relPath)
  if (text == null) return null
  // Shared with the client loader so a truncated brief names its get_venue_doc path
  // identically in platform and private mode.
  return briefText(text, relPath, maxChars)
}

/** Every doc path under docs/, in 'oanda/OANDA.md' form — for a listing/retrieval tool. */
export async function listServerDocs(): Promise<string[]> {
  const keys = await docs().getKeys()
  return keys.map(toPath)
}
