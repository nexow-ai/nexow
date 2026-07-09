// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { classifyDomains, autoChoice, defaultChoices, buildMergedBundle } from '~/sync/merge'
import { fingerprint } from '~/sync/baseline'
import type { BackupBundle } from '~/backup'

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

describe('classifyDomains', () => {
  it('marks a domain unchanged when both sides match', () => {
    const same = withWidgets('a')
    const base = fingerprint(same, 'acct', 1)
    expect(classifyDomains(base, same, withWidgets('a')).widgets).toBe('unchanged')
  })

  it('local-only when only local moved since the baseline', () => {
    const base = fingerprint(withWidgets('a'), 'acct', 1)
    expect(classifyDomains(base, withWidgets('a', 'b'), withWidgets('a')).widgets).toBe('local-only')
  })

  it('cloud-only when only the cloud moved since the baseline', () => {
    const base = fingerprint(withWidgets('a'), 'acct', 1)
    expect(classifyDomains(base, withWidgets('a'), withWidgets('a', 'c')).widgets).toBe('cloud-only')
  })

  it('conflict when BOTH sides moved since the baseline', () => {
    const base = fingerprint(withWidgets('a'), 'acct', 1)
    expect(classifyDomains(base, withWidgets('a', 'b'), withWidgets('a', 'c')).widgets).toBe('conflict')
  })

  it('a null baseline (first link) makes every differing domain a conflict', () => {
    expect(classifyDomains(null, withWidgets('a'), withWidgets('b')).widgets).toBe('conflict')
    expect(classifyDomains(null, withWidgets('a'), withWidgets('a')).widgets).toBe('unchanged')
  })

  it('isolates domains: a widget conflict leaves layout unchanged', () => {
    const base = fingerprint(withWidgets('a'), 'acct', 1)
    const states = classifyDomains(base, withWidgets('a', 'b'), withWidgets('a', 'c'))
    expect(states.widgets).toBe('conflict')
    expect(states.layout).toBe('unchanged')
    expect(states.settings).toBe('unchanged')
  })
})

describe('autoChoice / defaultChoices', () => {
  it('auto-takes the changed side, defaults conflicts to local', () => {
    expect(autoChoice('cloud-only')).toBe('cloud')
    expect(autoChoice('local-only')).toBe('local')
    expect(autoChoice('unchanged')).toBe('local')
    expect(autoChoice('conflict')).toBe('local')
    const states = { widgets: 'cloud-only', layout: 'local-only', settings: 'unchanged', connections: 'conflict' } as const
    expect(defaultChoices(states)).toEqual({ widgets: 'cloud', layout: 'local', settings: 'local', connections: 'local' })
  })
})

describe('buildMergedBundle', () => {
  it('takes each domain from its chosen side', () => {
    const local = bundle({ widgets: withWidgets('a', 'b').widgets, local: { 'nexow:workspaces:v1': 'LOCAL', 'nexow-theme': 'dark' } })
    const cloud = bundle({ widgets: withWidgets('a', 'c').widgets, local: { 'nexow:workspaces:v1': 'CLOUD', 'nexow-theme': 'light' } })
    const merged = buildMergedBundle(local, cloud, { widgets: 'cloud', layout: 'local', settings: 'cloud', connections: 'local' })
    expect(merged.widgets.widgets.map((w) => w.widgetId).sort()).toEqual(['a', 'c']) // cloud widgets
    expect(merged.local['nexow:workspaces:v1']).toBe('LOCAL') // local layout
    expect(merged.local['nexow-theme']).toBe('light') // cloud settings
  })

  it('ALWAYS keeps ephemeral chrome from local, regardless of choices', () => {
    const local = bundle({ local: { 'nexow-account-open': '1', 'nexow-theme': 'dark' } })
    const cloud = bundle({ local: { 'nexow-account-open': '0', 'nexow-theme': 'light' } })
    const merged = buildMergedBundle(local, cloud, { widgets: 'cloud', layout: 'cloud', settings: 'cloud', connections: 'cloud' })
    expect(merged.local['nexow-account-open']).toBe('1') // local chrome wins even with all-cloud
    expect(merged.local['nexow-theme']).toBe('light') // settings still from cloud
  })

  it('DELETION does not resurrect: taking the side that deleted keeps it gone', () => {
    // base had a+b; local deleted b (has a); cloud untouched (a+b) → widgets is local-only.
    const base = fingerprint(withWidgets('a', 'b'), 'acct', 1)
    const local = withWidgets('a')
    const cloud = withWidgets('a', 'b')
    const states = classifyDomains(base, local, cloud)
    expect(states.widgets).toBe('local-only')
    const merged = buildMergedBundle(local, cloud, defaultChoices(states))
    expect(merged.widgets.widgets.map((w) => w.widgetId)).toEqual(['a']) // b stays deleted
  })

  it('follows the LOCAL secrets policy for includesSecrets', () => {
    const local = bundle({ includesSecrets: false })
    const cloud = bundle({ includesSecrets: true, connections: [{ id: 'c1' } as never] })
    const merged = buildMergedBundle(local, cloud, { widgets: 'local', layout: 'local', settings: 'local', connections: 'local' })
    expect(merged.includesSecrets).toBe(false)
    expect(merged.connections).toEqual([]) // secrets-off device keeps its (empty) local creds
  })
})
