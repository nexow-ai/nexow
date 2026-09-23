// Server-only CHANGELOG.md reader. Vite `?raw` is not a Nitro loader — `nuxt
// dev` tried to open the literal path `CHANGELOG.md?raw` and failed to boot.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CHANGELOG_PAGE_SIZE, paginateChangelog, type ChangelogPage } from '../../app/utils/parseChangelog'

let cached: string | null = null

export function readChangelogMarkdown(): string {
  if (cached) return cached
  cached = readFileSync(fileURLToPath(new URL('../../CHANGELOG.md', import.meta.url)), 'utf8')
  return cached
}

export function changelogPage(offset = 0, limit = CHANGELOG_PAGE_SIZE): ChangelogPage {
  return paginateChangelog(readChangelogMarkdown(), offset, limit)
}
