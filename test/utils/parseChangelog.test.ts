// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  formatChangelogBullet,
  parseChangelogHighlights,
  pickDiverseHighlights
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
  it('returns bug fixes when a patch release has no features', () => {
    expect(parseChangelogHighlights(SAMPLE, '0.4.0-dev.5')).toEqual([
      'build — raise Node heap limit for Cloudflare Nitro bundling'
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
