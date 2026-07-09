// @vitest-environment node
//
// Two-device END-TO-END sync simulation. Drives the REAL pure sync core the way
// useSync does — fingerprint → decideReconcile → classifyDomains → buildMergedBundle —
// through a faithful fake "server" (a revision + a snapshot store enforcing the
// compare-and-swap and the empty-over-non-empty content guard). This is the automated,
// reproducible stand-in for a live two-profile run (which needs two interactive
// Supabase sign-ins): it exercises the exact convergence logic across devices, incl.
// the cases the Save button introduced (5/6/7), deletion-doesn't-resurrect, and the
// anti-wipe guard.

import { describe, it, expect } from 'vitest'
import { decideReconcile } from '~/sync/reconcile'
import { fingerprint, type SyncBaseline } from '~/sync/baseline'
import {
  classifyDomains,
  buildMergedBundle,
  defaultChoices,
  classifyItems,
  defaultItemChoices,
  type DomainChoice,
  type DomainState,
  type WidgetItemChoices,
  type WidgetItemCollection
} from '~/sync/merge'
import { hashString, widgetHashes, libraryHashes, groupHashes, type SyncDomain } from '~/sync/domains'
import type { SyncMeta } from '~/sync'
import type { BackupBundle } from '~/backup'

const WITEM_COLS: WidgetItemCollection[] = ['widgets', 'library', 'groups']

// ---- helpers ----------------------------------------------------------------

const ACCOUNT = 'user-1'
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  const o = value as Record<string, unknown>
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`
}
/** Whole-bundle content checksum (mirrors bundleChecksum's intent, sync + crypto-free). */
function wholeChecksum(b: BackupBundle): string {
  const { exportedAt: _drop, ...rest } = b
  return hashString(stable(rest))
}
function hasContent(b: BackupBundle): boolean {
  const w = b.widgets
  return (w?.widgets?.length ?? 0) > 0 || (w?.library?.length ?? 0) > 0 || (w?.groups?.length ?? 0) > 0 || (b.connections?.length ?? 0) > 0
}
const hasSyncable = (b: BackupBundle) => hasContent(b) || Object.keys(b.local ?? {}).length > 0

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const widget = (id: string, code = 'v1'): any => ({ widgetId: id, versions: [{ code }] })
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
function withWidgets(ids: string[], local: Record<string, string> = {}): BackupBundle {
  return bundle({ widgets: { widgets: ids.map((i) => widget(i)), logs: [], library: [], links: [], state: [], groups: [], usage: [] }, local })
}
const widgetIds = (b: BackupBundle) => b.widgets.widgets.map((w) => w.widgetId).sort()

// ---- the fake server (Storage blob + user_sync CAS + content guard) ---------

interface Server {
  revision: number
  snapshot: BackupBundle | null
  checksum: string | null
  hasContent: boolean
}
const newServer = (): Server => ({ revision: 0, snapshot: null, checksum: null, hasContent: false })

function serverMeta(s: Server): SyncMeta | null {
  if (s.revision === 0 || !s.snapshot) return null
  return { revision: s.revision, updated_at: null, device_id: null, includes_secrets: false, storage_path: `u/${s.revision}.json`, checksum: s.checksum, bundle_version: 1 }
}
/** sync_push: CAS on revision + refuse an empty snapshot over a non-empty one. */
function serverPush(s: Server, expected: number, b: BackupBundle, checksum: string): number | null {
  if (expected !== s.revision) return null // CAS miss (another device pushed)
  const content = hasContent(b)
  if (!content && s.hasContent) return null // anti-wipe: empty must not overwrite non-empty
  s.revision += 1
  s.snapshot = clone(b)
  s.checksum = checksum
  s.hasContent = content
  return s.revision
}

// ---- the device (mirrors useSync's decide + act, without the framework I/O) --

interface Device {
  bundle: BackupBundle
  baseline: SyncBaseline | null
  lastChecksum: string | null
  localRevision: number
}
const newDevice = (b: BackupBundle = bundle()): Device => ({ bundle: clone(b), baseline: null, lastChecksum: null, localRevision: 0 })

function adopt(dev: Device, b: BackupBundle, revision: number) {
  dev.bundle = clone(b)
  dev.baseline = fingerprint(b, ACCOUNT, revision)
  dev.lastChecksum = wholeChecksum(b)
  dev.localRevision = revision
}

type Resolver = (states: Record<SyncDomain, string>) => Record<SyncDomain, DomainChoice>
type ItemResolver = (collection: WidgetItemCollection, states: Record<string, DomainState>) => Record<string, DomainChoice>

/** Mirrors useSync.openMerge/applyMerge: whole-domain choices, plus PER-ITEM resolution
 *  of the widgets domain when it conflicts (phase 2). */
function merge(dev: Device, srv: Server, resolve?: Resolver, resolveItems?: ItemResolver) {
  const cloud = clone(srv.snapshot!)
  const states = classifyDomains(dev.baseline, dev.bundle, cloud)
  const choices = resolve ? resolve(states) : defaultChoices(states)
  let itemChoices: WidgetItemChoices | undefined
  if (states.widgets === 'conflict') {
    const lh = { widgets: widgetHashes(dev.bundle), library: libraryHashes(dev.bundle), groups: groupHashes(dev.bundle) }
    const ch = { widgets: widgetHashes(cloud), library: libraryHashes(cloud), groups: groupHashes(cloud) }
    itemChoices = { widgets: {}, library: {}, groups: {} }
    for (const col of WITEM_COLS) {
      const st = classifyItems(dev.baseline?.[col], lh[col], ch[col])
      itemChoices[col] = resolveItems ? resolveItems(col, st) : defaultItemChoices(st)
    }
  }
  const merged = buildMergedBundle(dev.bundle, cloud, choices, itemChoices)
  const rev = serverPush(srv, srv.revision, merged, wholeChecksum(merged))
  if (rev == null) throw new Error('merge push unexpectedly lost the CAS in a single-threaded sim')
  adopt(dev, merged, rev)
}

/** One "sync" the way useSync.reconcile/pushNow does: decide, then act. */
function sync(dev: Device, srv: Server, resolve?: Resolver, resolveItems?: ItemResolver) {
  const checksum = wholeChecksum(dev.bundle)
  const meta = serverMeta(srv)
  const action = decideReconcile({
    localHasContent: hasContent(dev.bundle),
    localHasSyncableState: hasSyncable(dev.bundle),
    localChecksum: checksum,
    baselineChecksum: dev.lastChecksum,
    localRevision: dev.localRevision,
    meta
  })
  switch (action) {
    case 'establish':
    case 'push': {
      const rev = serverPush(srv, dev.localRevision, dev.bundle, checksum)
      if (rev == null) merge(dev, srv, resolve, resolveItems) // CAS miss → both moved → merge
      else adopt(dev, dev.bundle, rev)
      break
    }
    case 'pull':
      adopt(dev, srv.snapshot!, srv.revision)
      break
    case 'adopt':
      adopt(dev, dev.bundle, meta!.revision)
      break
    case 'prompt':
      merge(dev, srv, resolve, resolveItems)
      break
    case 'idle':
      break
  }
  return action
}

// ---- scenarios --------------------------------------------------------------

describe('two-device sync flow', () => {
  it('case 2 + 3: A seeds the cloud, B adopts it', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a', 'b']))
    const B = newDevice() // empty

    expect(sync(A, srv)).toBe('establish')
    expect(srv.revision).toBe(1)
    expect(sync(B, srv)).toBe('pull')
    expect(widgetIds(B.bundle)).toEqual(['a', 'b'])
    expect(B.localRevision).toBe(1)
  })

  it('case 5 + 7: A saves an edit, B pulls the fast-forward', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a']))
    const B = newDevice()
    sync(A, srv) // establish rev1
    sync(B, srv) // pull rev1

    A.bundle = withWidgets(['a', 'c']) // A adds a widget
    expect(sync(A, srv)).toBe('push') // case 5: clean fast-forward push
    expect(srv.revision).toBe(2)

    expect(sync(B, srv)).toBe('pull') // case 7: cloud ahead, B unchanged → pull
    expect(widgetIds(B.bundle)).toEqual(['a', 'c'])
  })

  it('case 6/4: different domains changed on each side → auto-merge, converge', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a'], { 'nexow:workspaces:v1': 'L0', 'nexow-theme': 'dark' }))
    const B = newDevice()
    sync(A, srv) // rev1
    sync(B, srv) // pull rev1

    A.bundle = withWidgets(['a'], { 'nexow:workspaces:v1': 'L1', 'nexow-theme': 'dark' }) // A: layout
    sync(A, srv) // push rev2
    B.bundle = withWidgets(['a', 'b'], { 'nexow:workspaces:v1': 'L0', 'nexow-theme': 'dark' }) // B: widgets

    expect(sync(B, srv)).toBe('prompt') // both moved since baseline → merge
    // Auto-merge (no conflicting domain): B keeps A's layout AND B's new widget.
    expect(widgetIds(B.bundle)).toEqual(['a', 'b'])
    expect(B.bundle.local['nexow:workspaces:v1']).toBe('L1')
    expect(srv.revision).toBe(3)

    // A pulls the merged result → both devices identical.
    sync(A, srv)
    expect(widgetIds(A.bundle)).toEqual(widgetIds(B.bundle))
    expect(A.bundle.local['nexow:workspaces:v1']).toBe('L1')
  })

  it('deletion does not resurrect across a pull', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a', 'b']))
    const B = newDevice()
    sync(A, srv)
    sync(B, srv)

    A.bundle = withWidgets(['a']) // A deletes widget b
    sync(A, srv) // push rev2
    expect(sync(B, srv)).toBe('pull')
    expect(widgetIds(B.bundle)).toEqual(['a']) // b stays deleted, not resurrected
  })

  it('deletion survives a merge (delete on one side, unrelated edit on the other)', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a', 'b'], { 'nexow:workspaces:v1': 'L0' }))
    const B = newDevice()
    sync(A, srv)
    sync(B, srv)

    A.bundle = withWidgets(['a'], { 'nexow:workspaces:v1': 'L0' }) // A deletes b (widgets domain)
    sync(A, srv) // rev2
    B.bundle = withWidgets(['a', 'b'], { 'nexow:workspaces:v1': 'L1' }) // B edits layout only

    sync(B, srv) // merge: widgets cloud-only (A deleted b), layout local-only (B)
    expect(widgetIds(B.bundle)).toEqual(['a']) // b stays deleted
    expect(B.bundle.local['nexow:workspaces:v1']).toBe('L1') // B keeps its layout
  })

  it('anti-wipe: a transiently-empty device never pushes emptiness; restores once the cloud is ahead', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a', 'b']))
    const B = newDevice()
    sync(A, srv) // rev1
    sync(B, srv) // rev1

    A.bundle = bundle() // A's storage got cleared (transient empty)
    // At the SAME revision it idles — never pushes the empty snapshot (the wipe). The
    // `> localRevision` loop-guard (Gotcha 8) means it doesn't re-pull its own revision.
    expect(sync(A, srv)).toBe('idle')
    expect(srv.revision).toBe(1) // cloud untouched
    expect(hasContent(srv.snapshot!)).toBe(true)

    // Another device advances the cloud → the empty device now RESTORES instead of idling.
    B.bundle = withWidgets(['a', 'b', 'c'])
    sync(B, srv) // rev2
    expect(sync(A, srv)).toBe('pull')
    expect(widgetIds(A.bundle)).toEqual(['a', 'b', 'c'])
  })

  it('server refuses an empty snapshot over a non-empty one (CAS-level guard)', () => {
    const srv = newServer()
    serverPush(srv, 0, withWidgets(['a']), 'c1')
    expect(srv.revision).toBe(1)
    expect(serverPush(srv, 1, bundle(), 'empty')).toBeNull() // refused
    expect(srv.revision).toBe(1)
  })

  it('same-widget conflict: the user picks a side and it wins', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a']))
    const B = newDevice()
    sync(A, srv)
    sync(B, srv)

    // Both edit widget a's code from the same baseline.
    A.bundle = bundle({ widgets: { widgets: [widget('a', 'A-edit')], logs: [], library: [], links: [], state: [], groups: [], usage: [] } })
    sync(A, srv) // rev2
    B.bundle = bundle({ widgets: { widgets: [widget('a', 'B-edit')], logs: [], library: [], links: [], state: [], groups: [], usage: [] } })

    // Conflict on widget a → user keeps the cloud (A's) copy via a per-item choice.
    expect(sync(B, srv, undefined, () => ({ a: 'cloud' }))).toBe('prompt')
    expect(B.bundle.widgets.widgets[0].versions[0].code).toBe('A-edit')

    // A pulls → converges on the same code.
    sync(A, srv)
    expect(A.bundle.widgets.widgets[0].versions[0].code).toBe('A-edit')
  })

  it('a returning device on the same account fast-forwards without prompting', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a']))
    const B = newDevice()
    sync(A, srv) // rev1
    sync(B, srv) // rev1 (baseline kept)

    A.bundle = withWidgets(['a', 'b'])
    sync(A, srv) // rev2

    // B "signs out then back in" — baseline preserved, local untouched, cloud moved.
    const action = sync(B, srv)
    expect(action).toBe('pull') // silent fast-forward, never 'prompt'
    expect(widgetIds(B.bundle)).toEqual(['a', 'b'])
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const codes = (a: string, b: string): BackupBundle =>
    bundle({ widgets: { widgets: [widget('a', a), widget('b', b)], logs: [], library: [], links: [], state: [], groups: [], usage: [] } })
  const codeMap = (dev: Device) => Object.fromEntries(dev.bundle.widgets.widgets.map((w) => [w.widgetId, w.versions[0].code]))

  it('phase 2: keeps each side’s distinct per-widget edit (no whole-bucket loss)', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a', 'b']))
    const B = newDevice()
    sync(A, srv)
    sync(B, srv) // rev1: a,b both code v1

    A.bundle = codes('A2', 'v1')
    sync(A, srv) // A edits widget a → rev2
    B.bundle = codes('v1', 'B2') // B edits widget b (from the rev1 baseline)

    expect(sync(B, srv)).toBe('prompt') // widgets DOMAIN conflicts (both changed it)...
    expect(codeMap(B)).toEqual({ a: 'A2', b: 'B2' }) // ...but per-ITEM auto-merge keeps BOTH edits
    sync(A, srv) // A pulls the merged result
    expect(codeMap(A)).toEqual({ a: 'A2', b: 'B2' })
  })

  it('phase 2: a same-widget conflict is resolved item-by-item', () => {
    const srv = newServer()
    const A = newDevice(withWidgets(['a', 'b']))
    const B = newDevice()
    sync(A, srv)
    sync(B, srv)

    A.bundle = codes('A-cloud', 'B-cloud')
    sync(A, srv) // A edits BOTH widgets → rev2
    B.bundle = codes('A-local', 'B-local') // B edits BOTH → each widget conflicts

    // Resolve per item: keep B's widget a (local), take A's widget b (cloud).
    sync(B, srv, undefined, (_col, states) => {
      const c: Record<string, DomainChoice> = {}
      for (const id of Object.keys(states)) c[id] = id === 'a' ? 'local' : 'cloud'
      return c
    })
    expect(codeMap(B)).toEqual({ a: 'A-local', b: 'B-cloud' })
  })
})
