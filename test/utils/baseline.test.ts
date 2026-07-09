// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest'
import {
  fingerprint,
  diffAgainstBaseline,
  hasMeaningfulChanges,
  loadBaseline,
  saveBaseline,
  clearBaseline,
  baselineForAccount
} from '~/sync/baseline'
import type { BackupBundle } from '~/backup'

// Minimal localStorage so the persistence helpers exercise in a node env.
const store = new Map<string, string>()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k)
}

function bundle(over: Partial<BackupBundle> = {}): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: false,
    local: {},
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: [],
    ...over
  } as BackupBundle
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const widget = (id: string, code = 'x'): any => ({ widgetId: id, versions: [{ code }] })
function withWidgets(...ids: string[]): BackupBundle {
  return bundle({ widgets: { widgets: ids.map((i) => widget(i)), logs: [], library: [], links: [], state: [], groups: [], usage: [] } })
}

describe('fingerprint', () => {
  it('is stable + content-addressed (excludes exportedAt drift)', () => {
    const a = fingerprint(bundle({ exportedAt: 1 }), 'acct', 3)
    const b = fingerprint(bundle({ exportedAt: 999 }), 'acct', 3)
    expect(b.domains).toEqual(a.domains)
    expect(a.accountId).toBe('acct')
    expect(a.revision).toBe(3)
  })
  it('records per-widget hashes', () => {
    expect(Object.keys(fingerprint(withWidgets('a', 'b'), 'x', 1).widgets).sort()).toEqual(['a', 'b'])
  })
})

describe('diffAgainstBaseline', () => {
  it('reports nothing changed for an empty bundle vs a null baseline', () => {
    expect(hasMeaningfulChanges(bundle(), null)).toBe(false)
  })
  it('reports non-empty domains as changed vs a null baseline', () => {
    const d = diffAgainstBaseline(withWidgets('a'), null)
    expect(d.find((x) => x.domain === 'widgets')!.changed).toBe(true)
    expect(d.find((x) => x.domain === 'widgets')!.added).toBe(1)
    expect(d.find((x) => x.domain === 'layout')!.changed).toBe(false)
  })
  it('counts added / removed / modified widgets against a baseline', () => {
    const base = fingerprint(withWidgets('a', 'b'), 'acct', 1)
    // keep a (modified), drop b (removed), add c (added)
    const cur = bundle({
      widgets: { widgets: [widget('a', 'v2'), widget('c')], logs: [], library: [], links: [], state: [], groups: [], usage: [] }
    })
    const w = diffAgainstBaseline(cur, base).find((x) => x.domain === 'widgets')!
    expect(w).toMatchObject({ changed: true, added: 1, removed: 1, modified: 1 })
  })
  it('flags a layout change with no item counts', () => {
    const base = fingerprint(bundle({ local: { 'nexow:workspaces:v1': 'A' } }), 'acct', 1)
    const cur = bundle({ local: { 'nexow:workspaces:v1': 'B' } })
    const l = diffAgainstBaseline(cur, base).find((x) => x.domain === 'layout')!
    expect(l).toMatchObject({ changed: true, added: 0, removed: 0, modified: 0 })
  })
  it('ignores ephemeral-only edits', () => {
    const base = fingerprint(bundle({ local: { 'nexow-account-open': '0' } }), 'acct', 1)
    expect(hasMeaningfulChanges(bundle({ local: { 'nexow-account-open': '1' } }), base)).toBe(false)
  })
})

describe('persistence + account scoping', () => {
  beforeEach(() => {
    store.clear()
  })
  it('round-trips via localStorage', () => {
    const fp = fingerprint(withWidgets('a'), 'acct-1', 5)
    saveBaseline(fp)
    expect(loadBaseline()).toEqual(fp)
    clearBaseline()
    expect(loadBaseline()).toBeNull()
  })
  it('baselineForAccount ignores a cross-account baseline', () => {
    saveBaseline(fingerprint(withWidgets('a'), 'acct-1', 5))
    expect(baselineForAccount('acct-1')?.accountId).toBe('acct-1')
    expect(baselineForAccount('acct-2')).toBeNull()
    expect(baselineForAccount(null)).toBeNull()
  })
})
