// @vitest-environment node
// shred.ts — the pure data seams of cloud mode: workspaces blob <-> tree+screen docs,
// BackupBundle <-> doc writes. No I/O, so plain node assertions on round-trips and
// diffs are the whole story.
import { describe, it, expect } from 'vitest'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import type { BackupBundle } from '~/backup'
import type { Connection } from '~/connections/connectionTypes'
import type { DocCollection, DocWrite } from '~/sync/docTypes'
import { TREE_DOC_ID } from '~/sync/docTypes'
import {
  shredWorkspacesBlob,
  assembleWorkspacesBlob,
  diffWorkspacesBlob,
  bundleToDocs,
  docsToBundle,
  type WorkspacesBlob,
  type DocSnapshot
} from '~/sync/shred'

// ---------------------------------------------------------------------------------
// A realistic 2-workspace / 3-screen layout: one screen carries a mosaic group whose
// member widgets use CONTENT-relative fractions (groupId set), plus a free widget;
// one workspace has an icon, the other does not.
// ---------------------------------------------------------------------------------

const screen1: Dashboard = {
  id: 's1',
  name: 'Overview',
  widgets: [
    // group members: fractions relative to the group's content area
    { id: 'w-g1-a', fx: 0, fy: 0, fw: 0.5, fh: 1, title: 'Prices', groupId: 'g1' },
    { id: 'w-g1-b', fx: 0.5, fy: 0, fw: 0.5, fh: 1, title: 'Depth', groupId: 'g1' },
    // free widget: canvas-relative fractions
    { id: 'w-free', fx: 0.05, fy: 0.1, fw: 0.3, fh: 0.4, title: 'News' }
  ],
  groups: [
    {
      id: 'g1',
      fx: 0.4,
      fy: 0.05,
      fw: 0.55,
      fh: 0.6,
      title: 'Market',
      layout: 'mosaic',
      memberIds: ['w-g1-a', 'w-g1-b'],
      activeWidgetId: 'w-g1-a'
    }
  ]
}

const screen2: Dashboard = {
  id: 's2',
  name: 'Charts',
  widgets: [{ id: 'w-chart', fx: 0.2, fy: 0.2, fw: 0.6, fh: 0.6, title: 'Chart', locked: true }],
  locked: true
}

const screen3: Dashboard = {
  id: 's3',
  name: 'Notes',
  widgets: [{ id: 'w-notes', fx: 0, fy: 0, fw: 1, fh: 0.5, title: 'Notes' }],
  allowYScroll: true
}

function makeBlob(): WorkspacesBlob {
  return {
    schemaVersion: 1,
    workspaces: [
      { id: 'ws-a', name: 'Trading', icon: '📈', dashboards: [screen1, screen2] },
      { id: 'ws-b', name: 'Research', dashboards: [screen3] } // no icon on purpose
    ]
  }
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

describe('shredWorkspacesBlob / assembleWorkspacesBlob', () => {
  it('round-trips a realistic 2-workspace / 3-screen blob exactly', () => {
    const blob = makeBlob()
    const { tree, screens } = shredWorkspacesBlob(blob)

    expect(tree).toStrictEqual({
      schemaVersion: 1,
      workspaces: [
        { id: 'ws-a', name: 'Trading', icon: '📈', dashboardIds: ['s1', 's2'] },
        { id: 'ws-b', name: 'Research', dashboardIds: ['s3'] }
      ]
    })
    // absent icon stays ABSENT (not icon: undefined) — the docs are JSON-diffed
    expect('icon' in tree.workspaces[1]!).toBe(false)
    expect([...screens.keys()].sort()).toEqual(['s1', 's2', 's3'])
    expect(screens.get('s1')).toStrictEqual(screen1)

    // reassembly reproduces the original content blob byte-for-byte (structurally)
    expect(assembleWorkspacesBlob(tree, screens)).toStrictEqual(blob)
  })

  it('assemble returns null without a tree, and drops screens missing from the map', () => {
    expect(assembleWorkspacesBlob(undefined, new Map())).toBeNull()

    const { tree, screens } = shredWorkspacesBlob(makeBlob())
    screens.delete('s2') // a tombstoned screen racing a stale tree
    const out = assembleWorkspacesBlob(tree, screens)!
    expect(out.workspaces[0]!.dashboards.map((d) => d.id)).toEqual(['s1'])
    expect(out.workspaces[1]!.dashboards.map((d) => d.id)).toEqual(['s3'])
  })
})

describe('diffWorkspacesBlob', () => {
  /** Cached docs as the replicator would hold them after a previous persist. */
  function cachedDocs() {
    const { tree, screens } = shredWorkspacesBlob(makeBlob())
    return { tree, screens: screens as ReadonlyMap<string, unknown> }
  }

  it('returns [] when nothing changed', () => {
    const { tree, screens } = cachedDocs()
    expect(diffWorkspacesBlob(clone(makeBlob()), tree, screens)).toEqual([])
  })

  it('a screen edit writes only that screen doc', () => {
    const { tree, screens } = cachedDocs()
    const blob = clone(makeBlob())
    blob.workspaces[0]!.dashboards[0]!.widgets[2]!.fx = 0.42 // move the free widget on s1

    const writes = diffWorkspacesBlob(blob, tree, screens)
    expect(writes).toHaveLength(1)
    expect(writes[0]!.collection).toBe('screen')
    expect(writes[0]!.docId).toBe('s1')
    expect((writes[0]!.data as Dashboard).widgets[2]!.fx).toBe(0.42)
  })

  it('a removed screen tombstones its doc (and updates the tree)', () => {
    const { tree, screens } = cachedDocs()
    const blob = clone(makeBlob())
    blob.workspaces[0]!.dashboards = [blob.workspaces[0]!.dashboards[0]!] // drop s2

    const writes = diffWorkspacesBlob(blob, tree, screens)
    expect(writes).toHaveLength(2)
    const treeWrite = writes.find((w) => w.collection === 'workspaces')!
    expect(treeWrite.docId).toBe(TREE_DOC_ID)
    expect((treeWrite.data as { workspaces: { dashboardIds: string[] }[] }).workspaces[0]!.dashboardIds).toEqual(['s1'])
    const tombstone = writes.find((w) => w.collection === 'screen')!
    expect(tombstone).toEqual({ collection: 'screen', docId: 's2', data: null })
  })

  it('a workspace rename writes the tree doc only', () => {
    const { tree, screens } = cachedDocs()
    const blob = clone(makeBlob())
    blob.workspaces[1]!.name = 'Reading'

    const writes = diffWorkspacesBlob(blob, tree, screens)
    expect(writes).toHaveLength(1)
    expect(writes[0]!.collection).toBe('workspaces')
    expect(writes[0]!.docId).toBe(TREE_DOC_ID)
    expect((writes[0]!.data as { workspaces: { name: string }[] }).workspaces[1]!.name).toBe('Reading')
  })
})

// ---------------------------------------------------------------------------------
// BackupBundle <-> docs
// ---------------------------------------------------------------------------------

const conn1 = {
  id: 'c1',
  venueId: 'binance',
  label: 'Binance (live)',
  environment: 'live',
  scope: 'both',
  credentials: { apiKey: 'k-live', secret: 's-live' },
  accounts: [{ id: 'acc-1', label: 'main' }],
  defaultAccountId: 'acc-1',
  status: 'active',
  connectedAt: 1111
} as Connection

const conn2 = {
  id: 'c2',
  venueId: 'polymarket',
  label: 'Polymarket',
  environment: null,
  scope: 'data',
  credentials: {}, // keyless — no secrets to extract
  status: 'active',
  connectedAt: 2222
} as Connection

function makeBundle(local: Record<string, string>): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 1000,
    includesSecrets: true,
    local,
    widgets: {
      widgets: [
        { widgetId: 'w-free', versions: [], activeVersionId: null },
        { widgetId: 'w-chart', versions: [], activeVersionId: null, chat: [] }
      ],
      logs: [{ widgetId: 'w-free', entries: [{ level: 'log', message: 'device telemetry' }] }] as never[],
      library: [{ id: 'lib-1', title: 'Saved', versions: [], activeVersionId: null, createdAt: 1, updatedAt: 2 }],
      links: [{ id: 'link-1', sourceWidgetId: 'w-free', targetWidgetId: 'w-chart' }],
      attachments: [
        { id: 'att-1', widgetId: 'w-free', kind: 'bot', targetId: 'bot-1', label: 'Price Alert', enabled: true, createdAt: 1, updatedAt: 2 }
      ],
      state: [{ widgetId: 'w-free', state: { count: 3 } }],
      groups: [{ id: 'glib-1', title: 'Pair', layout: 'mosaic', members: [], createdAt: 3, updatedAt: 4 }],
      usage: [{ id: 'u-1', tokens: 123 }],
      notices: [{ id: 'n-1', at: 9, level: 'success', kind: 'achievement', source: 'reputation', title: 'Badge unlocked' }],
      thumbnails: [{ id: 'w-free', dataUrl: 'data:image/jpeg;base64,AAA', updatedAt: 5 }],
      screenLibrary: [
        {
          id: 'slib-1',
          title: 'Desk',
          screen: { title: 'Desk', widgets: [], groups: [], links: [] },
          createdAt: 6,
          updatedAt: 7
        }
      ],
      workspaceLibrary: [
        { id: 'wlib-1', title: 'Trading', screens: [], createdAt: 8, updatedAt: 9 }
      ]
    },
    connections: [conn1, conn2],
    secrets: [{ name: 'anthropic', value: 'sk-ant-test' }]
  }
}

/** Feed writes into a snapshot the way the cache would end up holding them. */
function snapshotOf(writes: DocWrite[]): DocSnapshot {
  const m = new Map<DocCollection, Map<string, unknown>>()
  for (const w of writes) {
    let b = m.get(w.collection)
    if (!b) {
      b = new Map()
      m.set(w.collection, b)
    }
    if (w.data == null) b.delete(w.docId)
    else b.set(w.docId, w.data)
  }
  return {
    get: (c, id) => m.get(c)?.get(id),
    getAll: (c) => [...(m.get(c)?.values() ?? [])],
    entries: (c) => [...(m.get(c)?.entries() ?? [])]
  }
}

describe('bundleToDocs', () => {
  const blob = makeBlob()
  const bundle = makeBundle({
    'nexow:workspaces:v1': JSON.stringify(blob),
    'nexow-locale': 'es',
    'nexow:polygon-direct': '1', // settings by prefix rule
    'nexow-panels-width': '320', // window-scoped — stays device-local
    'nexow-sync-device': 'dev-1' // sync bookkeeping — never a doc
  })
  const { writes, connectionCredentials, byokSecrets } = bundleToDocs(bundle)
  const find = (c: DocCollection, id: string) => writes.find((w) => w.collection === c && w.docId === id)

  it('explodes every store into per-entity docs and shreds the workspaces blob', () => {
    // A widget DECOMPOSES: the head keeps only the active pointer (+ meta), while each
    // version and each chat message becomes its own doc. See WIDGET_CHILD_SEP — the old
    // single row was both the replication unit and the LWW conflict unit, which made two
    // writers unable to both survive and re-uploaded every version's code on any change.
    // An empty chat is omitted rather than stored as [].
    expect(find('widget', 'w-free')?.data).toEqual({
      widgetId: 'w-free',
      versions: [],
      activeVersionId: bundle.widgets.widgets[0]!.activeVersionId ?? null
    })
    expect(find('widget', 'w-chart')?.data).toEqual({
      widgetId: 'w-chart',
      versions: [],
      activeVersionId: bundle.widgets.widgets[1]!.activeVersionId ?? null
    })
    // ...and the versions live in their own collection, keyed `<widgetId>:<versionId>`.
    for (const rec of bundle.widgets.widgets) {
      for (const v of rec.versions) {
        expect(find('widget-version', `${rec.widgetId}:${v.id}`)?.data)
          .toEqual({ widgetId: rec.widgetId, version: v })
      }
    }
    expect(find('library', 'lib-1')?.data).toEqual(bundle.widgets.library[0])
    expect(find('link', 'link-1')?.data).toEqual(bundle.widgets.links[0])
    // Attachments are the ONLY record that a widget's rebuilt code listens to a bot or
    // an agent. Omitting them here made privacy-mode activation — a MOVE that wipes the
    // cloud afterwards — destroy every one of them.
    expect(find('attachment', 'att-1')?.data).toEqual(bundle.widgets.attachments![0])
    expect(find('state', 'w-free')?.data).toEqual(bundle.widgets.state[0])
    expect(find('group', 'glib-1')?.data).toEqual(bundle.widgets.groups[0])
    expect(find('usage', 'u-1')?.data).toEqual(bundle.widgets.usage![0])
    // The account's platform-notice history has to survive a privacy-mode move —
    // it is the only copy of every badge and alert the user was ever shown.
    expect(find('notice', 'n-1')?.data).toEqual(bundle.widgets.notices![0])
    expect(find('thumbnail', 'w-free')?.data).toEqual(bundle.widgets.thumbnails![0])
    expect(find('screen-lib', 'slib-1')?.data).toEqual(bundle.widgets.screenLibrary![0])
    expect(find('workspace-lib', 'wlib-1')?.data).toEqual(bundle.widgets.workspaceLibrary![0])

    // the blob shreds into tree + one doc per screen
    expect(find('workspaces', TREE_DOC_ID)).toBeTruthy()
    for (const id of ['s1', 's2', 's3']) expect(find('screen', id)).toBeTruthy()
  })

  it('keeps every head field but versions and chat: lineage, origin, app, icon travel with the move', () => {
    const rec = {
      widgetId: 'w-app',
      versions: [{ id: 'v1', prompt: '', code: 'x', createdAt: 1 }],
      activeVersionId: 'v1',
      chat: [{ id: 'm1', role: 'user', content: 'hi', createdAt: 1 }],
      meta: { title: 'App' },
      lineage: { id: 'lin-app', createdAt: 1, originAuthorId: 'u1' },
      origin: { kind: 'widget', source: 'migration', legacyId: 'bot-1' },
      app: { target: 'canonical' },
      icon: { glyph: 'x' }
    }
    const moved = bundleToDocs({ ...bundle, widgets: { ...bundle.widgets, widgets: [rec] } } as never).writes
    const head = moved.find((w) => w.collection === 'widget' && w.docId === 'w-app')?.data
    // A head without its lineage got a fresh one at the next commit, and lost its backend.
    expect(head).toEqual({
      widgetId: 'w-app',
      versions: [],
      activeVersionId: 'v1',
      meta: { title: 'App' },
      lineage: rec.lineage,
      origin: rec.origin,
      app: rec.app,
      icon: rec.icon
    })
    expect(moved.some((w) => w.collection === 'widget-version' && w.docId === 'w-app:v1')).toBe(true)
    expect(moved.some((w) => w.collection === 'widget-chat' && w.docId === 'w-app:m1')).toBe(true)
  })

  it('replicates only durable settings keys; drops chrome, bookkeeping and logs', () => {
    expect(find('settings', 'nexow-locale')?.data).toEqual({ v: 'es' })
    expect(find('settings', 'nexow:polygon-direct')?.data).toEqual({ v: '1' })
    expect(writes.some((w) => w.docId === 'nexow-panels-width')).toBe(false)
    expect(writes.some((w) => w.docId === 'nexow-sync-device')).toBe(false)
    // the raw blob key itself never becomes a settings doc
    expect(find('settings', 'nexow:workspaces:v1')).toBeUndefined()
    // widget logs are device telemetry: no collection carries them
    expect(new Set(writes.map((w) => w.collection))).toEqual(
      new Set([
        'widget', 'library', 'link', 'attachment', 'state', 'group', 'usage', 'notice', 'thumbnail',
        'screen-lib', 'workspace-lib',
        'workspaces', 'screen', 'settings', 'connection'
      ])
    )
  })

  it('splits connection credentials out to the vault and flags hasCredentials', () => {
    const c1 = find('connection', 'c1')?.data as Record<string, unknown>
    expect(c1.hasCredentials).toBe(true)
    expect('credentials' in c1).toBe(false)
    expect(c1.label).toBe('Binance (live)')

    const c2 = find('connection', 'c2')?.data as Record<string, unknown>
    expect(c2.hasCredentials).toBe(false)
    expect('credentials' in c2).toBe(false)

    expect(connectionCredentials).toEqual([
      { connectionId: 'c1', credentials: { apiKey: 'k-live', secret: 's-live' } }
    ])
    expect(byokSecrets).toEqual([{ name: 'anthropic', value: 'sk-ant-test' }])
  })

  it('round-trips through docsToBundle (logs empty, credentials stay out)', () => {
    const out = docsToBundle(snapshotOf(writes), 4242)

    expect(out.format).toBe('nexow-backup')
    expect(out.exportedAt).toBe(4242)
    // The decompose→assemble round trip restores whole WidgetRecords: a bundle is the
    // portable shape (it also restores into the monolithic IndexedDB driver), so the
    // three-collection storage form must not leak into it. An empty `chat` normalizes away.
    expect(out.widgets.widgets).toEqual(
      bundle.widgets.widgets.map((r) => {
        const { chat, ...rest } = r
        return chat?.length ? { ...rest, chat } : rest
      })
    )
    expect(out.widgets.library).toEqual(bundle.widgets.library)
    expect(out.widgets.links).toEqual(bundle.widgets.links)
    expect(out.widgets.attachments).toEqual(bundle.widgets.attachments)
    expect(out.widgets.state).toEqual(bundle.widgets.state)
    expect(out.widgets.groups).toEqual(bundle.widgets.groups)
    expect(out.widgets.usage).toEqual(bundle.widgets.usage)
    expect(out.widgets.notices).toEqual(bundle.widgets.notices)
    expect(out.widgets.thumbnails).toEqual(bundle.widgets.thumbnails)
    expect(out.widgets.screenLibrary).toEqual(bundle.widgets.screenLibrary)
    expect(out.widgets.workspaceLibrary).toEqual(bundle.widgets.workspaceLibrary)
    expect(out.widgets.logs).toEqual([]) // logs never rode the cloud

    // the workspaces blob reassembles to the exact original content
    expect(JSON.parse(out.local['nexow:workspaces:v1']!)).toStrictEqual(blob)
    expect(out.local['nexow-locale']).toBe('es')
    expect(out.local['nexow:polygon-direct']).toBe('1')
    expect(out.local['nexow-panels-width']).toBeUndefined()

    // connections come back credential-less (vault merge is the caller's job),
    // with the cloud-only hasCredentials flag stripped
    expect(out.connections).toHaveLength(2)
    const outC1 = out.connections.find((c) => c.id === 'c1')!
    expect(outC1.credentials).toEqual({})
    expect('hasCredentials' in outC1).toBe(false)
    expect(outC1.label).toBe('Binance (live)')
    expect(out.secrets).toEqual([])
  })
})

describe('bundleToDocs — malformed workspaces blob', () => {
  it('migrates an unreadable layout blob as nothing, without throwing', () => {
    const bundle = makeBundle({
      'nexow:workspaces:v1': '{definitely not json',
      'nexow-locale': 'en'
    })
    const { writes } = bundleToDocs(bundle) // must not throw
    expect(writes.some((w) => w.collection === 'workspaces')).toBe(false)
    expect(writes.some((w) => w.collection === 'screen')).toBe(false)
    // the rest of the move is unpoisoned
    expect(writes.find((w) => w.collection === 'settings' && w.docId === 'nexow-locale')?.data).toEqual({ v: 'en' })
    expect(writes.some((w) => w.collection === 'widget')).toBe(true)
  })

  it('treats an empty/shapeless blob as nothing too', () => {
    for (const raw of ['null', '{}', '{"workspaces":[]}', '"just a string"']) {
      const { writes } = bundleToDocs(makeBundle({ 'nexow:workspaces:v1': raw }))
      expect(writes.some((w) => w.collection === 'workspaces'), raw).toBe(false)
      expect(writes.some((w) => w.collection === 'screen'), raw).toBe(false)
    }
  })
})
