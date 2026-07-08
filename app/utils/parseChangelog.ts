// Parse semantic-release CHANGELOG.md for the release banner. Called at build
// time from nuxt.config so only the current version's highlights ship in the
// bundle — no manual releaseNotes.ts curation per deploy.

const VERSION_HEADING = /^#+\s*\[([^\]]+)\]/
const SUBSECTION_HEADING = /^###\s+(.+)$/

/** Prefer user-facing sections; fall back so patch-only releases still surface. */
const HIGHLIGHT_SECTIONS = ['Features', 'Bug Fixes', 'BREAKING CHANGES'] as const

/** Strip conventional-commit scope prefix and trailing commit link. */
export function formatChangelogBullet(raw: string): string {
  return raw
    .replace(/^\*\s*/, '')
    .replace(/\s*\(\[[^\]]+\]\([^)]+\)\)\s*$/, '')
    .trim()
    .replace(/\*\*([^*]+):\*\*\s*/, '$1 — ')
}

function extractVersionSection(changelog: string, version: string): string | undefined {
  const lines = changelog.split('\n')
  let start = -1

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i]?.match(VERSION_HEADING)
    if (match?.[1] === version) {
      start = i + 1
      break
    }
  }
  if (start < 0) return undefined

  const body: string[] = []
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (VERSION_HEADING.test(line)) break
    body.push(line)
  }
  return body.join('\n')
}

function extractSubsection(section: string, title: string): string | undefined {
  const lines = section.split('\n')
  let start = -1

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i]?.match(SUBSECTION_HEADING)
    if (match?.[1]?.trim() === title) {
      start = i + 1
      break
    }
  }
  if (start < 0) return undefined

  const body: string[] = []
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (SUBSECTION_HEADING.test(line) || VERSION_HEADING.test(line)) break
    if (line.startsWith('* ')) body.push(line)
  }
  return body.join('\n')
}

function scopeFromBullet(formatted: string): string {
  const match = formatted.match(/^([^—]+)/)
  return match?.[1]?.trim().toLowerCase() ?? formatted.toLowerCase()
}

/** One line per scope when possible so the banner reads like a digest, not a dump. */
export function pickDiverseHighlights(items: string[], max = 6): string[] {
  const picked: string[] = []
  const seenScopes = new Set<string>()

  for (const item of items) {
    const scope = scopeFromBullet(item)
    if (seenScopes.has(scope)) continue
    seenScopes.add(scope)
    picked.push(item)
    if (picked.length >= max) break
  }

  if (picked.length < max) {
    for (const item of items) {
      if (picked.includes(item)) continue
      picked.push(item)
      if (picked.length >= max) break
    }
  }

  return picked
}

/** Highlights for `version`, baked into runtimeConfig.public at build time. */
export function parseChangelogHighlights(
  changelog: string,
  version: string,
  max = 6
): string[] {
  const section = extractVersionSection(changelog, version)
  if (!section) return []

  for (const heading of HIGHLIGHT_SECTIONS) {
    const block = extractSubsection(section, heading)
    if (!block) continue

    const formatted = block
      .split('\n')
      .map(formatChangelogBullet)
      .filter(Boolean)

    if (formatted.length) return pickDiverseHighlights(formatted, max)
  }

  return []
}
