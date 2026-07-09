// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { classifyDomains, autoChoice, defaultChoices, buildMergedBundle, classifyItems, mergeWidgetsDomain, defaultItemChoices, hasGenuineConflict } from '~/sync/merge'
import type { DomainState, WidgetItemStates } from '~/sync/merge'
import type { SyncDomain } from '~/sync/domains'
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

// ---- per-item (phase 2) -----------------------------------------------------

describe('classifyItems', () => {
  it('classifies each id: unchanged / added / removed / modified', () => {
    const base = { a: '1', b: '1', d: '1' }
    const local = { a: '1', b: '2', c: '1' } // b modified, c added, d removed
    const cloud = { a: '1', b: '1', d: '1', e: '1' } // e added
    const s = classifyItems(base, local, cloud)
    expect(s.a).toBe('unchanged')
    expect(s.b).toBe('local-only') // only local changed b
    expect(s.c).toBe('local-only') // added on local
    expect(s.d).toBe('local-only') // removed on local (changed vs base); cloud unchanged
    expect(s.e).toBe('cloud-only') // added on cloud
  })
  it('conflicts when both change the same id; null base → any differ is a conflict', () => {
    expect(classifyItems({ a: '0' }, { a: '1' }, { a: '2' }).a).toBe('conflict')
    expect(classifyItems(undefined, { a: '1' }, { a: '2' }).a).toBe('conflict')
    expect(classifyItems(undefined, { a: '1' }, { a: '1' }).a).toBe('unchanged')
  })
  it('defaultItemChoices auto-takes the changed side', () => {
    expect(defaultItemChoices({ a: 'cloud-only', b: 'local-only', c: 'unchanged' })).toEqual({ a: 'cloud', b: 'local', c: 'local' })
  })
})

describe('mergeWidgetsDomain', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wrec = (id: string, code = 'v1'): any => ({ widgetId: id, versions: [{ code }] })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dump = (over: Record<string, unknown> = {}): any => ({ widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [], ...over })

  it('keeps each side’s distinct per-widget edit', () => {
    const local = dump({ widgets: [wrec('a', 'A2'), wrec('b', 'B1')] })
    const cloud = dump({ widgets: [wrec('a', 'A1'), wrec('b', 'B2')] })
    const merged = mergeWidgetsDomain(local, cloud, { widgets: { a: 'local', b: 'cloud' }, library: {}, groups: {} })
    expect(Object.fromEntries(merged.widgets.map((w) => [w.widgetId, (w as { versions: { code: string }[] }).versions[0].code]))).toEqual({ a: 'A2', b: 'B2' })
  })

  it('drops a widget removed on the chosen side (deletion respected)', () => {
    const local = dump({ widgets: [wrec('a')] }) // b deleted locally
    const cloud = dump({ widgets: [wrec('a'), wrec('b')] })
    const merged = mergeWidgetsDomain(local, cloud, { widgets: { a: 'local', b: 'local' }, library: {}, groups: {} })
    expect(merged.widgets.map((w) => w.widgetId)).toEqual(['a'])
  })

  it('filters dangling links once a widget is gone', () => {
    const local = dump({ widgets: [wrec('a'), wrec('b')], links: [{ id: 'l1', sourceWidgetId: 'a', targetWidgetId: 'b' }] })
    const cloud = dump({ widgets: [wrec('a')] })
    const merged = mergeWidgetsDomain(local, cloud, { widgets: { a: 'local', b: 'cloud' }, library: {}, groups: {} })
    expect(merged.widgets.map((w) => w.widgetId)).toEqual(['a']) // b:'cloud' → cloud lacks b → dropped
    expect(merged.links).toEqual([]) // l1 (a→b) dangles → filtered
  })

  it('takes each surviving widget’s state from its chosen side', () => {
    const local = dump({ widgets: [wrec('a')], state: [{ widgetId: 'a', state: { v: 1 } }] })
    const cloud = dump({ widgets: [wrec('a')], state: [{ widgetId: 'a', state: { v: 2 } }] })
    const merged = mergeWidgetsDomain(local, cloud, { widgets: { a: 'cloud' }, library: {}, groups: {} })
    expect(merged.state).toEqual([{ widgetId: 'a', state: { v: 2 } }])
  })

  it('unions logs + usage (telemetry never lost)', () => {
    const local = dump({ logs: [{ versionId: 'v1' }], usage: [{ id: 'u1' }] })
    const cloud = dump({ logs: [{ versionId: 'v2' }], usage: [{ id: 'u1' }, { id: 'u2' }] })
    const merged = mergeWidgetsDomain(local, cloud, { widgets: {}, library: {}, groups: {} })
    expect((merged.logs as { versionId: string }[]).map((l) => l.versionId).sort()).toEqual(['v1', 'v2'])
    expect((merged.usage as { id: string }[]).map((u) => u.id).sort()).toEqual(['u1', 'u2'])
  })
})

describe('buildMergedBundle — per-item widgets', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wrec = (id: string, code = 'v1'): any => ({ widgetId: id, versions: [{ code }] })
  it('merges widgets per-item while other domains stay whole', () => {
    const local = bundle({
      widgets: { widgets: [wrec('a', 'A2'), wrec('b', 'B1')], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
      local: { 'nexow-theme': 'dark' }
    })
    const cloud = bundle({
      widgets: { widgets: [wrec('a', 'A1'), wrec('b', 'B2')], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
      local: { 'nexow-theme': 'light' }
    })
    const merged = buildMergedBundle(
      local,
      cloud,
      { widgets: 'local', layout: 'local', settings: 'cloud', connections: 'local' },
      { widgets: { a: 'local', b: 'cloud' }, library: {}, groups: {} }
    )
    expect(Object.fromEntries(merged.widgets.widgets.map((w) => [w.widgetId, (w as { versions: { code: string }[] }).versions[0].code]))).toEqual({ a: 'A2', b: 'B2' })
    expect(merged.local['nexow-theme']).toBe('light') // settings domain still taken whole (cloud)
  })
})

describe('hasGenuineConflict', () => {
  const states = (over: Partial<Record<SyncDomain, DomainState>> = {}): Record<SyncDomain, DomainState> => ({
    widgets: 'unchanged',
    layout: 'unchanged',
    settings: 'unchanged',
    connections: 'unchanged',
    ...over
  })

  it('is false when nothing conflicts (all one-sided or unchanged)', () => {
    expect(hasGenuineConflict(states())).toBe(false)
    expect(hasGenuineConflict(states({ layout: 'local-only', settings: 'cloud-only' }))).toBe(false)
  })

  it('is true when a non-widgets domain conflicts', () => {
    expect(hasGenuineConflict(states({ settings: 'conflict' }))).toBe(true)
    expect(hasGenuineConflict(states({ connections: 'conflict' }))).toBe(true)
  })

  it('defers a conflicting widgets domain to its per-item states', () => {
    const itemStates: WidgetItemStates = {
      widgets: { a: 'local-only', b: 'cloud-only' }, // disjoint edits — NOT a real clash
      library: {},
      groups: {}
    }
    expect(hasGenuineConflict(states({ widgets: 'conflict' }), itemStates)).toBe(false)

    itemStates.widgets.a = 'conflict' // now the same widget changed on both sides
    expect(hasGenuineConflict(states({ widgets: 'conflict' }), itemStates)).toBe(true)
  })

  it('treats a conflicting widgets domain with NO item breakdown as a conflict', () => {
    expect(hasGenuineConflict(states({ widgets: 'conflict' }))).toBe(true)
  })
})
