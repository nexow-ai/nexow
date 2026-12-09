// Parse semantic-release CHANGELOG.md for the release banner. Called at build
// time from nuxt.config so only the current version's highlights ship in the
// bundle — no manual releaseNotes.ts curation per deploy.

const VERSION_HEADING = /^#+\s*\[([^\]]+)\]/
const SUBSECTION_HEADING = /^###\s+(.+)$/

/** Prefer user-facing sections; fall back so patch-only releases still surface. */
const HIGHLIGHT_SECTIONS = ['Features', 'Bug Fixes', 'BREAKING CHANGES'] as const

/** Scopes that describe how Nexow is built and shipped, not what a user sees.
 *  A release made only of these shows no banner at all: "promote stg to main
 *  only after the suite is green" means nothing to the person using the app. */
const INTERNAL_SCOPES = new Set(['ci', 'build', 'deps', 'release', 'test', 'tests', 'e2e', 'chore', 'docs', 'lint', 'dev'])

/** Strip conventional-commit scope prefix, the trailing commit link and any
 *  "closes #…" issue links semantic-release appends after it. */
export function formatChangelogBullet(raw: string): string {
  return raw
    .replace(/^\*\s*/, '')
    .replace(/\s*\(\[[^\]]+\]\([^)]+\)\)(?:,\s*closes\b.*)?\s*$/i, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim()
    .replace(/\*\*([^*]+):\*\*\s*/, '$1 — ')
}

/** A formatted bullet about the pipeline rather than the product. */
export function isInternalHighlight(formatted: string): boolean {
  const sep = formatted.indexOf(' — ')
  return sep !== -1 && INTERNAL_SCOPES.has(formatted.slice(0, sep).trim().toLowerCase())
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

export interface ChangelogRelease {
  version: string
  heading: string
  body: string
}

/** Split a semantic-release CHANGELOG.md into preamble + per-version bodies. */
export function splitChangelogReleases(changelog: string): {
  preamble: string
  releases: ChangelogRelease[]
} {
  const lines = changelog.split('\n')
  const releases: ChangelogRelease[] = []
  const preamble: string[] = []
  let current: { version: string, heading: string, lines: string[] } | null = null

  for (const line of lines) {
    const match = line.match(VERSION_HEADING)
    if (match?.[1]) {
      if (current) {
        releases.push({
          version: current.version,
          heading: current.heading,
          body: current.lines.join('\n').trimEnd()
        })
      }
      current = { version: match[1], heading: line, lines: [line] }
    }
    else if (current) {
      current.lines.push(line)
    }
    else {
      preamble.push(line)
    }
  }
  if (current) {
    releases.push({
      version: current.version,
      heading: current.heading,
      body: current.lines.join('\n').trimEnd()
    })
  }

  return { preamble: preamble.join('\n').trimEnd(), releases }
}

/** First HTML/API page. Recent history only — the full file is ~480 KB. */
export const CHANGELOG_PAGE_SIZE = 8

export interface ChangelogPage {
  markdown: string
  offset: number
  limit: number
  total: number
  hasMore: boolean
}

/** Slice of the changelog for the public docs page / API. */
export function paginateChangelog(
  changelog: string,
  offset = 0,
  limit = CHANGELOG_PAGE_SIZE
): ChangelogPage {
  const { preamble, releases } = splitChangelogReleases(changelog)
  const start = Math.max(0, Math.floor(offset) || 0)
  const size = Math.min(40, Math.max(1, Math.floor(limit) || CHANGELOG_PAGE_SIZE))
  const slice = releases.slice(start, start + size)
  const parts: string[] = []
  if (start === 0 && preamble) parts.push(preamble)
  for (const release of slice) parts.push(release.body)
  return {
    markdown: parts.filter(Boolean).join('\n\n'),
    offset: start,
    limit: slice.length,
    total: releases.length,
    hasMore: start + slice.length < releases.length
  }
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
      .filter((line) => line && !isInternalHighlight(line))

    if (formatted.length) return pickDiverseHighlights(formatted, max)
  }

  return []
}
