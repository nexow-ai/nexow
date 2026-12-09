// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CHANGELOG_PAGE_SIZE,
  formatChangelogBullet,
  paginateChangelog,
  parseChangelogHighlights,
  pickDiverseHighlights,
  splitChangelogReleases
} from '~/utils/parseChangelog'

const SAMPLE = `
# [0.4.0-dev.5](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.4...v0.4.0-dev.5) (2026-07-07)

### Bug Fixes

* **build:** raise Node heap limit for Cloudflare Nitro bundling ([87f26d7](https://github.com/nexow-ai/nexow/commit/87f26d7))

# [0.4.0-dev.4](https://github.com/nexow-ai/nexow/compare/v0.4.0-dev.3...v0.4.0-dev.4) (2026-07-07)

### Features

* **account:** add bots tab with inbox and cloud broker management ([937c268](https://github.com/nexow-ai/nexow/commit/937c268))
* **account:** add community usernames and sign-in onboarding ([3ee7265](https://github.com/nexow-ai/nexow/commit/3ee7265))
* **bots:** add AI codegen prompt and composable ([7f692c1](https://github.com/nexow-ai/nexow/commit/7f692c1))
`

describe('formatChangelogBullet', () => {
  it('strips scope markdown and commit links', () => {
    expect(formatChangelogBullet(
      '* **account:** add bots tab ([937c268](https://github.com/nexow-ai/nexow/commit/937c268))'
    )).toBe('account — add bots tab')
  })

  it('drops the "closes #…" links semantic-release appends after the commit', () => {
    expect(formatChangelogBullet(
      '* **ci:** promote stg ([6412ea1](https://github.com/x/commit/6412ea1)), closes [#443](https://github.com/x/issues/443)'
    )).toBe('ci — promote stg')
  })
})

describe('pickDiverseHighlights', () => {
  it('prefers one entry per scope', () => {
    const items = [
      'account — first',
      'account — second',
      'bots — codegen'
    ]
    expect(pickDiverseHighlights(items, 6)).toEqual([
      'account — first',
      'bots — codegen',
      'account — second'
    ])
  })
})

describe('parseChangelogHighlights', () => {
  it('shows nothing for a release made only of pipeline changes', () => {
    expect(parseChangelogHighlights(SAMPLE, '0.4.0-dev.5')).toEqual([])
  })

  it('returns user-facing bug fixes when a patch release has no features, minus the pipeline ones', () => {
    const md = `# [1.0.1](x) (2026-12-09)

### Bug Fixes

* **ci:** promote stg to main only after the promotion PR's suite is green ([6412ea1](https://github.com/nexow-ai/nexow/commit/6412ea1)), closes [#443](https://github.com/nexow-ai/nexow/issues/443)
* **canvas:** select a tiled widget with a modifier click ([ef65645](https://github.com/nexow-ai/nexow/commit/ef65645))
`
    expect(parseChangelogHighlights(md, '1.0.1')).toEqual([
      'canvas — select a tiled widget with a modifier click'
    ])
  })

  it('returns diverse features for a feature release', () => {
    const highlights = parseChangelogHighlights(SAMPLE, '0.4.0-dev.4', 2)
    expect(highlights).toHaveLength(2)
    expect(highlights[0]).toContain('account —')
    expect(highlights[1]).toContain('bots —')
  })

  it('returns empty for unknown versions', () => {
    expect(parseChangelogHighlights(SAMPLE, '9.9.9')).toEqual([])
  })

  it('parses the repo CHANGELOG for a released version with highlights', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const changelog = readFileSync(`${root}/CHANGELOG.md`, 'utf8')
    const version = changelog
      .split('\n')
      .map((line) => line.match(/^##\s+\[([^\]]+)\]/)?.[1])
      .filter((v): v is string => Boolean(v))
      .find((v) => parseChangelogHighlights(changelog, v).length > 0)

    expect(version).toBeDefined()
    const highlights = parseChangelogHighlights(changelog, version!)
    expect(highlights.length).toBeGreaterThan(0)
    expect(highlights.length).toBeLessThanOrEqual(6)
  })
})

describe('splitChangelogReleases / paginateChangelog', () => {
  it('splits the sample into two version bodies', () => {
    const { preamble, releases } = splitChangelogReleases(SAMPLE)
    expect(preamble).toBe('')
    expect(releases.map((r) => r.version)).toEqual(['0.4.0-dev.5', '0.4.0-dev.4'])
    expect(releases[0]?.body).toContain('### Bug Fixes')
    expect(releases[1]?.body).toContain('### Features')
  })

  it('keeps the first page small and leaves older releases for later', () => {
    const first = paginateChangelog(SAMPLE, 0, 1)
    expect(first.total).toBe(2)
    expect(first.hasMore).toBe(true)
    expect(first.limit).toBe(1)
    expect(first.markdown).toContain('0.4.0-dev.5')
    expect(first.markdown).not.toContain('### Features')

    const rest = paginateChangelog(SAMPLE, 1, 1)
    expect(rest.hasMore).toBe(false)
    expect(rest.markdown).toContain('### Features')
    expect(rest.markdown).not.toContain('### Bug Fixes')
  })

  it('pages the repo CHANGELOG well under the raw file size', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const changelog = readFileSync(`${root}/CHANGELOG.md`, 'utf8')
    const page = paginateChangelog(changelog, 0, CHANGELOG_PAGE_SIZE)
    expect(page.total).toBeGreaterThan(CHANGELOG_PAGE_SIZE)
    expect(page.hasMore).toBe(true)
    expect(page.markdown.length).toBeLessThan(80_000)
    expect(page.markdown.length).toBeLessThan(changelog.length / 4)
  })
})
