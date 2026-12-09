// @vitest-environment node
//
// The promotion gate runs the suite in parallel shards and only a MERGED report is
// held to the coverage floor. Three ways that silently stops being the gate,
// pinned here: a shard count that drifts from the matrix (a slice of files that
// never runs), a floor applied per shard (every shard fails, or someone drops
// the floor to make it pass), and a gate job that no longer waits on the tests.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ci = readFileSync(
  fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url)),
  'utf8'
)

function job(name: string): string {
  const start = ci.indexOf(`\n  ${name}:\n`)
  if (start < 0) throw new Error(`no ${name} job in ci.yml`)
  const next = ci.slice(start + 1).search(/\n {2}[a-z][\w-]*:\n/)
  return next < 0 ? ci.slice(start) : ci.slice(start, start + 1 + next)
}

describe('the promotion suite in CI', () => {
  const tests = job('tests')

  it('runs every shard of the matrix, each exactly once', () => {
    const matrix = /shard: \[([\d, ]+)\]/.exec(tests)?.[1]?.split(',').map((s) => Number(s.trim())) ?? []
    const total = Number(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/.exec(tests)?.[1])
    expect(matrix.length).toBeGreaterThanOrEqual(4)
    expect(total).toBe(matrix.length)
    expect(matrix).toEqual(Array.from({ length: total }, (_, i) => i + 1))
  })

  // The dev → stg PR is the last gate: once it merges, stg deploys and is cloned onto
  // main by a GITHUB_TOKEN push, which starts no workflow. So the suite runs for
  // commits headed into stg (and main), never on feature PRs into dev or on branch
  // pushes. The target comes from `Detect web changes`, which reads it from the
  // pull_request event or from the dispatch release.yml sends for a release commit.
  it('runs on PRs into stg and main, with coverage and no per-shard floor', () => {
    expect(tests).toContain("(needs.changes.outputs.base == 'stg' || needs.changes.outputs.base == 'main')")
    expect(tests).not.toMatch(/outputs\.base == 'dev'/)
    expect(tests).not.toContain("github.event_name == 'push'")
    const changes = job('changes')
    expect(changes).toContain('base: ${{ github.base_ref || inputs.base }}')
    expect(changes).not.toContain("github.event_name == 'push'")
    // A dispatch only ever asks for the stg depth.
    expect(ci).toMatch(/workflow_dispatch:\n\s+inputs:\n\s+base:[\s\S]*?options: \[stg\]/)
    expect(tests).toContain('--reporter=blob')
    expect(tests).toContain('--coverage')
    for (const metric of ['lines', 'functions', 'statements', 'branches']) {
      expect(tests).toContain(`--coverage.thresholds.${metric}=0`)
    }
    expect(tests).toContain('fail-fast: false')
    expect(tests).toContain('include-hidden-files: true')
    // A slice can't meet the per-area floors either; the merge job applies them.
    expect(tests).toMatch(/COVERAGE_SLICE: '1'/)
  })

  it('holds the merged report to the floor in vitest.config.ts', () => {
    const coverage = job('coverage')
    expect(coverage).toContain('needs: [tests]')
    expect(coverage).toContain('--merge-reports')
    expect(coverage).toContain('--coverage')
    // The floor comes from the config: nothing here may lower it.
    expect(coverage).not.toMatch(/coverage\.thresholds/)
  })

  it('does not let the gate pass while tests failed or were cancelled', () => {
    const gate = job('gate')
    // `changes` (desktop-only PRs skip the web jobs) is held to the same rule.
    expect(gate).toMatch(/needs: \[promotion, changes, checks, budget, tests, coverage, migrations\]/)
    expect(gate).toContain('cancelled')
  })

  it('builds and checks the first-visit payload budget on PRs, so a green PR cannot fail Deploy', () => {
    const budget = job('budget')
    expect(budget).toContain('bun run build')
    expect(budget).toContain('bun run perf:budget')
    expect(budget).toContain('--max-old-space-size=12288')
    expect(job('gate')).toMatch(/budget='\$\{\{ needs\.budget\.result \}\}'/)
  })
})
