// Server-only CHANGELOG.md reader. Imported as raw so Nitro bundles the file
// for Workers (no filesystem there) while `nuxt dev` still resolves it.
import changelog from '../../CHANGELOG.md?raw'
import { CHANGELOG_PAGE_SIZE, paginateChangelog, type ChangelogPage } from '../../app/utils/parseChangelog'

export function readChangelogMarkdown(): string {
  return changelog
}

export function changelogPage(offset = 0, limit = CHANGELOG_PAGE_SIZE): ChangelogPage {
  return paginateChangelog(changelog, offset, limit)
}
