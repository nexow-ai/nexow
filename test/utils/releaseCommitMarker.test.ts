// @vitest-environment node
//
// The release bot's commit is always the head of dev, so it is the head commit
// of every dev → stg promotion pull request. GitHub's own skip tokens in its
// message ([skip actions], [skip ci]…) skip that pull request's CI too, and the
// promotion suite — the production gate — silently never ran. The bot marks
// its commits with a marker of our own instead, which the workflows check for;
// these tests keep the two in step.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string) => readFileSync(`${root}${path}`, 'utf8')

const GITHUB_SKIP_TOKENS =
  /\[(skip ci|ci skip|no ci|skip actions|actions skip)\]|skip-checks:\s*true/i
const MARKER = '[release-commit]'

function releaseCommitMessage(): string {
  const config = createRequire(import.meta.url)(`${root}.releaserc.cjs`) as {
    plugins: unknown[]
  }
  const git = config.plugins.find(
    (p): p is [string, { message: string }] => Array.isArray(p) && p[0] === '@semantic-release/git'
  )
  if (!git) throw new Error('no @semantic-release/git plugin in .releaserc.cjs')
  return git[1].message
}

describe('the release commit marker', () => {
  it('is not a token that makes GitHub skip pull request CI', () => {
    const message = releaseCommitMessage()
    expect(message).toContain(MARKER)
    expect(message).not.toMatch(GITHUB_SKIP_TOKENS)
  })

  it('is what Release and Deploy check before re-running on a bot commit', () => {
    for (const workflow of ['release.yml', 'deploy.yml']) {
      const text = read(`.github/workflows/${workflow}`)
      expect(text, workflow).toContain(`!contains(github.event.head_commit.message, '${MARKER}')`)
    }
  })

  it('is what the main-branch guards accept as a release commit', () => {
    for (const workflow of ['release.yml', 'ci.yml']) {
      expect(read(`.github/workflows/${workflow}`), workflow).toContain("grep -q '\\[release-commit\\]'")
    }
  })

  it('also marks the dev ← main sync commit, with no GitHub skip token', () => {
    const script = read('scripts/sync-dev-with-main.mjs')
    const message = /SYNC_MESSAGE =\s*'([^']+)'/.exec(script)?.[1] ?? ''
    expect(message).toContain(MARKER)
    expect(message).not.toMatch(GITHUB_SKIP_TOKENS)
  })

  it('no workflow still checks for the old GitHub skip token', () => {
    for (const workflow of ['release.yml', 'deploy.yml', 'ci.yml']) {
      const code = read(`.github/workflows/${workflow}`)
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('#'))
        .join('\n')
      expect(code, workflow).not.toMatch(GITHUB_SKIP_TOKENS)
    }
  })
})
