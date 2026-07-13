// @vitest-environment node
//
// Signing in no longer asks you to resolve your own data — it merges. That is only safe if the
// merge genuinely ADDS rather than picks a winner, because nobody is watching it.
//
// The old merge resolved layout and settings a whole DOMAIN at a time, which meant "both sides
// changed something under layout" could only be answered by adopting one side's entire
// workspace blob — silently deleting every screen the other side had. That was survivable while
// a human had to click "Apply merge"; it is not survivable unattended. These tests pin the two
// properties the silent path depends on: the workspace tree unions by id, and the settings map
// merges key by key.

import { describe, it, expect } from 'vitest'
import { mergeLocalMap, mergeWorkspacesBlob, mergeWidgetsDomain } from '~/sync/merge'
import { hashString } from '~/sync/domains'

const h = (v: string) => hashString(v)

function tree(workspaces: unknown[]): string {
  return JSON.stringify({ schemaVersion: 1, workspaces })
}
function ws(id: string, dashboards: unknown[] = []) {
  return { id, name: id, dashboards }
}
function dash(id: string, widgets: { id: string }[] = []) {
  return { id, name: id, widgets, groups: [] }
}

describe('the workspace tree unions — a merge never deletes the other side’s screens', () => {
  it('keeps workspaces that only one side has', () => {
    const local = tree([ws('w-local')])
    const cloud = tree([ws('w-cloud')])
    const merged = JSON.parse(mergeWorkspacesBlob(local, cloud)) as { workspaces: { id: string }[] }
    expect(merged.workspaces.map((w) => w.id).sort()).toEqual(['w-cloud', 'w-local'])
  })

  it('keeps screens that only one side has, inside a shared workspace', () => {
    const local = tree([ws('w1', [dash('screen-a')])])
    const cloud = tree([ws('w1', [dash('screen-b')])])
    const merged = JSON.parse(mergeWorkspacesBlob(local, cloud)) as {
      workspaces: { dashboards: { id: string }[] }[]
    }
    // THE REGRESSION: picking a side here would have destroyed one of these two screens.
    expect(merged.workspaces[0]!.dashboards.map((d) => d.id).sort()).toEqual(['screen-a', 'screen-b'])
  })

  it('keeps widgets that only one side placed on a shared screen', () => {
    const local = tree([ws('w1', [dash('s1', [{ id: 'wid-local' }])])])
    const cloud = tree([ws('w1', [dash('s1', [{ id: 'wid-cloud' }])])])
    const merged = JSON.parse(mergeWorkspacesBlob(local, cloud)) as {
      workspaces: { dashboards: { widgets: { id: string }[] }[] }[]
    }
    expect(merged.workspaces[0]!.dashboards[0]!.widgets.map((w) => w.id).sort()).toEqual([
      'wid-cloud',
      'wid-local'
    ])
  })

  it('this device wins for the SAME id touched on both sides', () => {
    const local = tree([ws('w1', [dash('s1', [{ id: 'x', fx: 0.1 } as never])])])
    const cloud = tree([ws('w1', [dash('s1', [{ id: 'x', fx: 0.9 } as never])])])
    const merged = JSON.parse(mergeWorkspacesBlob(local, cloud)) as {
      workspaces: { dashboards: { widgets: { id: string; fx: number }[] }[] }[]
    }
    const w = merged.workspaces[0]!.dashboards[0]!.widgets
    expect(w).toHaveLength(1)
    expect(w[0]!.fx).toBe(0.1) // local
  })

  it('falls back to this device rather than inventing a tree from garbage', () => {
    expect(mergeWorkspacesBlob('{"workspaces":[]}', 'not json')).toBe('{"workspaces":[]}')
  })
})

describe('the local map merges key by key', () => {
  const WS = 'nexow:workspaces:v1'

  it('takes a key only one side has', () => {
    const out = mergeLocalMap({}, { 'nexow-theme': 'dark' }, { 'nexow-locale': 'es' }, h)
    expect(out['nexow-theme']).toBe('dark')
    expect(out['nexow-locale']).toBe('es') // NOT dropped just because "settings" also changed locally
  })

  it('takes the side that moved when the other is unchanged since the baseline', () => {
    const base = { 'nexow-theme': h('dark') }
    // Cloud moved to light; local still on the baseline value.
    const out = mergeLocalMap(base, { 'nexow-theme': 'dark' }, { 'nexow-theme': 'light' }, h)
    expect(out['nexow-theme']).toBe('light')
  })

  it('respects a deletion made by one side', () => {
    const base = { 'nexow-theme': h('dark') }
    const out = mergeLocalMap(base, {}, { 'nexow-theme': 'dark' }, h) // local deleted it
    expect(out['nexow-theme']).toBeUndefined() // not resurrected from the cloud
  })

  it('this device wins when both sides changed the same key', () => {
    const base = { 'nexow-theme': h('dark') }
    const out = mergeLocalMap(base, { 'nexow-theme': 'rose' }, { 'nexow-theme': 'light' }, h)
    expect(out['nexow-theme']).toBe('rose')
  })

  it('but the WORKSPACE tree is merged rather than won — the whole point', () => {
    const base = { [WS]: h('old') }
    const local = { [WS]: tree([ws('w1', [dash('mine')])]) }
    const cloud = { [WS]: tree([ws('w1', [dash('theirs')])]) }
    const out = mergeLocalMap(base, local, cloud, h) // both sides moved
    const merged = JSON.parse(out[WS]!) as { workspaces: { dashboards: { id: string }[] }[] }
    expect(merged.workspaces[0]!.dashboards.map((d) => d.id).sort()).toEqual(['mine', 'theirs'])
  })

  it('ephemeral device chrome always stays local', () => {
    const out = mergeLocalMap({}, { 'nexow-welcome-dismissed': '1' }, { 'nexow-welcome-dismissed': '0' }, h)
    expect(out['nexow-welcome-dismissed']).toBe('1')
  })

  it('with NO baseline, a differing key keeps this device but still absorbs the cloud’s extras', () => {
    const out = mergeLocalMap(
      undefined,
      { 'nexow-theme': 'dark' },
      { 'nexow-theme': 'light', 'nexow-locale': 'es' },
      h
    )
    expect(out['nexow-theme']).toBe('dark')
    expect(out['nexow-locale']).toBe('es')
  })
})

describe('merging widgets does not silently wipe rendered previews', () => {
  it('carries thumbnails through, filtered to surviving widgets', () => {
    const local = {
      widgets: [{ widgetId: 'a' }],
      library: [],
      groups: [],
      links: [],
      state: [],
      logs: [],
      usage: [],
      thumbnails: [{ widgetId: 'a', dataUrl: 'local-a' }]
    }
    const cloud = {
      widgets: [{ widgetId: 'b' }],
      library: [],
      groups: [],
      links: [],
      state: [],
      logs: [],
      usage: [],
      thumbnails: [{ widgetId: 'b', dataUrl: 'cloud-b' }, { widgetId: 'gone', dataUrl: 'orphan' }]
    }
    const merged = mergeWidgetsDomain(local as never, cloud as never, {
      widgets: { a: 'local', b: 'cloud' },
      library: {},
      groups: {}
    })
    const ids = (merged.thumbnails ?? []).map((t) => (t as { widgetId: string }).widgetId).sort()
    // Both survive; the orphan (no widget) is dropped. Previously ALL of them were dropped.
    expect(ids).toEqual(['a', 'b'])
  })
})
