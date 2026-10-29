// The built-in examples' BYTES — `starter/widgets` and `starter/templates` as read by
// the bundler.
//
// Split from starterPack.ts (the pure format) because the globs below are Vite-only,
// and the seed/pull scripts import the format from plain Node.
//
// TWO very different loads live here:
//
//   The CATALOGUE (titles + cover URLs) is eager and tiny. The category picker draws
//   ~120 cards' worth of covers and names, so it must not wait on anything. Titles come
//   from a NAMED import of each template.json — Vite's JSON plugin emits one export per
//   top-level key, so the bundle keeps the title strings and tree-shakes the rest
//   (prompts, history, versions). Covers are `?url` imports: a hashed asset path per
//   file, fetched only when an <img> asks for it.
//
//   The CONTENT (template.json, chat.json, every vN.js) is lazy, per slug. The pack is
//   ~9 MB of widget code across 118 folders and a new account installs the handful of
//   categories it picked, so the old one-eager-chunk approach would make everyone
//   download everything. nuxt.config's manualChunks folds each slug's files into ONE
//   chunk (`starter-<slug>`) — a widget is one request, not one per version — and the
//   service worker's globIgnores keeps those chunks out of the precache, so an install
//   never pulls examples nobody asked for.

import {
  buildStarterScreens,
  parseStarterChat,
  parseTemplate,
  type StarterEntry,
  type StarterManifest,
  type StarterScreen
} from '~/onboarding/starterPack'

type Loader = () => Promise<string>

/** Every content file of every example, lazily, as text. */
const CONTENT = import.meta.glob('../../starter/{widgets,templates}/*/*.{json,js}', {
  query: '?raw',
  import: 'default'
}) as Record<string, Loader>

/** Each example's display title (named JSON import — see the header). */
const TITLES = import.meta.glob('../../starter/{widgets,templates}/*/template.json', {
  import: 'title',
  eager: true
}) as Record<string, unknown>

/** Each example's marketplace cover, as a URL. Two examples have none. */
const COVERS = import.meta.glob('../../starter/{widgets,templates}/*/cover.jpg', {
  query: '?url',
  import: 'default',
  eager: true
}) as Record<string, string>

/** `../../starter/<folder>/<slug>/<file>` → [slug, file]. */
function split(path: string): [string, string] | null {
  const parts = path.split('/')
  const file = parts[parts.length - 1]
  const slug = parts[parts.length - 2]
  return file && slug ? [slug, file] : null
}

/** Group a flat glob by slug. A slug present in both folders keeps the first seen —
 *  the pack test pins that no slug is, so this is a tie-break, not a policy. */
function bySlug<T>(glob: Record<string, T>): Map<string, Map<string, T>> {
  const out = new Map<string, Map<string, T>>()
  for (const [path, value] of Object.entries(glob)) {
    const parts = split(path)
    if (!parts) continue
    const [slug, file] = parts
    const bucket = out.get(slug) ?? new Map<string, T>()
    if (!bucket.has(file)) bucket.set(file, value)
    out.set(slug, bucket)
  }
  return out
}

function readJson(text: string | undefined): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    // A malformed file means that one widget is skipped, not that somebody's first
    // day fails.
    return null
  }
}

// ---- catalogue (eager) --------------------------------------------------------

export interface StarterCatalogEntry {
  title: string
  /** Absent for the examples that ship without a cover. */
  cover?: string
}

let catalog: Map<string, StarterCatalogEntry> | null = null

/** slug → title + cover, for drawing the picker. Built once. */
export function starterCatalog(): Map<string, StarterCatalogEntry> {
  if (catalog) return catalog
  const covers = new Map<string, string>()
  for (const [path, url] of Object.entries(COVERS)) {
    const parts = split(path)
    if (parts && !covers.has(parts[0])) covers.set(parts[0], url)
  }
  catalog = new Map()
  for (const [path, title] of Object.entries(TITLES)) {
    const parts = split(path)
    if (!parts || typeof title !== 'string' || !title.trim() || catalog.has(parts[0])) continue
    const cover = covers.get(parts[0])
    catalog.set(parts[0], { title: title.trim(), ...(cover ? { cover } : {}) })
  }
  return catalog
}

// ---- content (lazy) -----------------------------------------------------------

const FILES = bySlug(CONTENT)

/** How many examples load at once. Each is one chunk; this keeps a "select all"
 *  from opening a hundred requests in the same tick on a phone. */
const CONCURRENCY = 6

/** Read one example's folder. null when it is missing or its template is unreadable. */
async function loadEntry(slug: string): Promise<StarterEntry | null> {
  const files = FILES.get(slug)
  const templateFile = files?.get('template.json')
  if (!files || !templateFile) return null
  try {
    const texts = new Map<string, string>()
    await Promise.all(
      [...files].map(async ([file, load]) => {
        texts.set(file, await load())
      })
    )
    const template = parseTemplate(readJson(texts.get('template.json')))
    if (!template || template.slug !== slug) return null
    return {
      template,
      chat: parseStarterChat(readJson(texts.get('chat.json'))),
      code: (file: string) => texts.get(file)
    }
  } catch {
    // A chunk that failed to download (flaky network, a deploy that rotated hashes
    // mid-session) costs that one example, not the whole screen.
    return null
  }
}

/** Load the given examples' folders. Missing or unreadable ones are simply absent. */
export async function loadStarterEntries(slugs: readonly string[]): Promise<Map<string, StarterEntry>> {
  const queue = [...new Set(slugs)]
  const out = new Map<string, StarterEntry>()
  async function worker() {
    for (let slug = queue.shift(); slug !== undefined; slug = queue.shift()) {
      const entry = await loadEntry(slug)
      if (entry) out.set(slug, entry)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker))
  return out
}

/**
 * A manifest's screens, assembled: load exactly the slugs it places, then lay them out
 * (buildStarterScreens skips any that did not load).
 *
 * `rows` re-points each template at the asset ids of the database being talked to
 * (see resolveAsset) — pass what `widget_templates` returned, or nothing when that read
 * failed and the bundled ids are the best answer available.
 */
export async function loadStarterScreens(
  manifest: StarterManifest,
  rows?: Map<string, { asset_id?: string; root_id?: string; version?: number }>
): Promise<StarterScreen[]> {
  const slugs = manifest.screens.flatMap((s) => s.widgets.map((w) => w.slug))
  return buildStarterScreens(manifest, await loadStarterEntries(slugs), rows)
}
