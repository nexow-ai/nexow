// The starter pack's BYTES — `starter/` as read by the bundler.
//
// Split from starterPack.ts (the pure format) for two reasons. The glob below is
// Vite-only, and the seed/pull scripts import the format from plain Node; and this
// module is EAGER, so importing it pulls the whole pack — ten widgets' code, their
// conversations and their histories — into one chunk.
//
// That eagerness is the point. A lazy glob would emit ~50 tiny chunks and seeding a new
// account would open fifty requests; one dynamic import of this module fetches the pack
// as a single file, and only when a pack is actually being seeded (nothing else imports
// it, so it never lands in the entry bundle).

import manifestRaw from '../../starter/manifest.json?raw'
import {
  buildStarterScreens,
  parseManifest,
  parseStarterChat,
  parseTemplate,
  type StarterEntry,
  type StarterScreen
} from '~/onboarding/starterPack'

/** Every file under starter/widgets, as text, keyed by module path. */
const FILES = import.meta.glob('../../starter/widgets/**/*.{json,js}', {
  query: '?raw',
  import: 'default',
  eager: true
}) as Record<string, string>

/** `../../starter/widgets/<slug>/<file>` → [slug, file]. */
function split(path: string): [string, string] | null {
  const parts = path.split('/')
  const file = parts[parts.length - 1]
  const slug = parts[parts.length - 2]
  return file && slug ? [slug, file] : null
}

function readJson(text: string | undefined): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    // A malformed file means that one widget is skipped, not that the app fails to
    // boot on somebody's first day.
    return null
  }
}

/** Group the flat glob into one bundle of files per slug. */
function bySlug(): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>()
  for (const [path, text] of Object.entries(FILES)) {
    const parts = split(path)
    if (!parts) continue
    const [slug, file] = parts
    const bucket = out.get(slug) ?? new Map<string, string>()
    bucket.set(file, text)
    out.set(slug, bucket)
  }
  return out
}

function entries(): Map<string, StarterEntry> {
  const out = new Map<string, StarterEntry>()
  for (const [slug, files] of bySlug()) {
    const template = parseTemplate(readJson(files.get('template.json')))
    if (!template || template.slug !== slug) continue
    out.set(slug, {
      template,
      chat: parseStarterChat(readJson(files.get('chat.json'))),
      code: (file: string) => files.get(file)
    })
  }
  return out
}

/**
 * The pack, assembled and laid out.
 *
 * `rows` re-points each template at the asset ids of the database being talked to
 * (see resolveAsset) — pass what `widget_templates` returned, or nothing when that
 * read failed and the bundled ids are the best answer available.
 */
export function starterScreens(
  rows?: Map<string, { asset_id?: string; root_id?: string; version?: number }>
): StarterScreen[] {
  const manifest = parseManifest(readJson(manifestRaw))
  if (!manifest) return []
  return buildStarterScreens(manifest, entries(), rows)
}

/** The workspace icon from the manifest, for the rail. */
export function starterWorkspaceIcon(): string | undefined {
  return parseManifest(readJson(manifestRaw))?.workspace?.icon
}
