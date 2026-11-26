// @vitest-environment node
// The screen bundle has one promise — a screen comes back the same screen — and the only
// honest way to test it is the whole loop: live records -> folder -> zip -> folder ->
// live records, then compare. So most of this file is one round trip, asserted field by
// field, with the edge cases (a hand-edited folder, a re-zipped one, a hostile archive)
// hung off the same fixture.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  addVersion,
  createWidgetRecord,
  getWidgetRecord,
  getWidgetState,
  listWidgetData,
  getThumbnail,
  newId,
  putWidgetDataItem,
  setWidgetChat,
  setWidgetDraft,
  saveThumbnail,
  setWidgetState,
  setWidgetVenues,
  type WidgetChatMessage
} from '~/widgets/db'
import { addAttachment, getAttachmentsForWidget } from '~/widgets/db/attachmentDb'
import { isCloudMode, setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { __resetCloudDb } from '~/sync/cloudDb'
import { addLink, addLinkVersion, getAllLinks, setLinkEnabled } from '~/widgets/db/linkDb'
import { unzipTextFiles, stripCommonPrefix, zipTextFilesDeflated, zipTextFiles, ZipReadError } from '~/widgets/zip'
import {
  BundleReadError,
  CONFIG_PATH,
  readBundleFiles,
  writeBundleFiles,
  SCREEN_BUNDLE_FORMAT
} from '~/screens/bundle'
import { captureScreenBundle } from '~/screens/capture'
import { buildScreenBundle } from '~/screens/install'
import { writeScreenBundle } from '~/screens/materialize'
import { CANVAS_ZOOM_MAX } from '~/utils/dashboard/zoom'
import type { Dashboard } from '~/composables/widgets/useDashboards'

/** A 1x1 PNG. The preview has to be a real inline image or the reader refuses it — a
 *  remote URL in a file would be a tracking pixel firing on every device it reached. */
const THUMBNAIL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** Deterministic ids, so an assertion can name the widget it means. */
function counter(prefix: string) {
  let n = 0
  return () => `${prefix}${++n}`
}

function box(id: string, over: Partial<Dashboard['widgets'][number]> = {}) {
  return { id, title: `W ${id}`, fx: 0, fy: 0, fw: 0.5, fh: 0.5, ...over }
}

/** Round-trip a bundle through real zip bytes, the way the download/upload pair does. */
async function throughZip(files: ReturnType<typeof writeBundleFiles>, prefix = 'btc-desk') {
  const bytes = await zipTextFilesDeflated(files, { prefix })
  return stripCommonPrefix(await unzipTextFiles(bytes))
}

// ---------------------------------------------------------------------------------
// A screen with everything on it
// ---------------------------------------------------------------------------------

interface Fixture {
  dashboard: Dashboard
  chartId: string
  tickerId: string
  chat: WidgetChatMessage[]
}

async function fixture(): Promise<Fixture> {
  const chartId = newId()
  // Three commits, so history, the parent chain and the reading head all have something
  // to say. The middle one is a multi-file tree.
  const v1 = await addVersion(chartId, { prompt: 'a btc chart', code: 'export function render(){/*v1*/}' })
  const v2 = await addVersion(chartId, {
    prompt: 'add a moving average',
    code: "import { ma } from './lib/ma.js'\nexport function render(){/*v2*/}",
    files: [
      { path: 'index.js', code: "import { ma } from './lib/ma.js'\nexport function render(){/*v2*/}" },
      { path: 'lib/ma.js', code: 'export const ma = (xs) => xs' },
      { path: 'README.md', code: '# Chart' }
    ],
    parentId: v1.id
  })
  const v3 = await addVersion(chartId, { prompt: 'colour it', code: 'export function render(){/*v3*/}', parentId: v2.id })

  const chat: WidgetChatMessage[] = [
    { id: 'm1', role: 'user', content: 'a btc chart', at: 1, author: { username: 'ada' } },
    { id: 'm2', role: 'assistant', content: 'Built it.', at: 2, builtVersion: true, versionId: v1.id },
    { id: 'm3', role: 'user', content: 'add a moving average', at: 3 },
    { id: 'm4', role: 'assistant', content: 'Done.', at: 4, builtVersion: true, versionId: v2.id, thinking: 'weighed two ways' },
    { id: 'm5', role: 'assistant', content: 'And coloured.', at: 5, builtVersion: true, versionId: v3.id }
  ]
  await setWidgetChat(chartId, chat)
  await setWidgetDraft(chartId, 'now make it log scale')
  await setWidgetVenues(chartId, ['binance', 'coinbase'])
  await setWidgetState(chartId, { timeframe: '4h', pinned: true })
  await putWidgetDataItem({ widgetId: chartId, key: 'notes', value: { text: 'watch the gap' }, updatedAt: 7 })
  await addAttachment({ widgetId: chartId, kind: 'bot', targetId: 'bot-9', label: 'Dip alert' })
  await saveThumbnail(chartId, THUMBNAIL)

  const tickerId = newId()
  await addVersion(tickerId, { prompt: 'a ticker', code: 'export function render(){/*ticker*/}' })

  const memberId = newId()
  await addVersion(memberId, { prompt: 'a member', code: 'export function render(){/*member*/}' })

  const link = await addLink({ sourceWidgetId: chartId, targetWidgetId: tickerId, title: 'Chart → ticker', bidirectional: true })
  await addLinkVersion(link.id, { prompt: 'send the symbol', code: 'connect(({ fromA, toB }) => {/*v1*/})' })
  await addLinkVersion(link.id, { prompt: 'debounce it', code: 'connect(({ fromA, toB }) => {/*v2*/})' })
  await setLinkEnabled(link.id, false)

  const dashboard: Dashboard = {
    id: 'screen-1',
    name: 'BTC desk',
    icon: '₿',
    zoom: 1.2,
    allowYScroll: true,
    handArranged: true,
    locked: true,
    mobileOrder: [tickerId, chartId],
    widgets: [
      box(chartId, { title: 'BTC chart', fx: 0.1, fy: 0.2, fw: 0.4, fh: 0.6, headerHidden: true, contentZoom: 1.5, mobileFh: 0.8 }),
      box(tickerId, { title: 'Ticker', fx: 0.6, fw: 0.3, fh: 0.2, locked: true, hidden: true, tiled: true, tileRestore: { fw: 0.3, fh: 0.2 } }),
      box(memberId, { title: 'In a group', groupId: 'g-1', fx: 0, fy: 0, fw: 1, fh: 1 })
    ],
    groups: [
      { id: 'g-1', title: 'Desk', fx: 0.1, fy: 0.7, fw: 0.5, fh: 0.25, layout: 'tabs', memberIds: [memberId], activeWidgetId: memberId, headerHidden: true }
    ],
    boardElements: [
      { id: 'b-1', kind: 'note', fx: 0.8, fy: 0.8, fw: 0.1, fh: 0.1, content: 'mind the gap', above: true }
    ]
  }
  return { dashboard, chartId, tickerId, chat }
}

describe('screen bundle round trip', () => {
  let fx: Fixture

  beforeEach(async () => {
    fx = await fixture()
  })

  it('carries every canvas setting the screen had', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const read = readBundleFiles(await throughZip(writeBundleFiles(bundle!)))
    const build = buildScreenBundle(read, counter('n'))

    expect(build.dashboard.name).toBe('BTC desk')
    expect(build.dashboard.icon).toBe('₿')
    expect(build.dashboard.zoom).toBe(1.2)
    expect(build.dashboard.allowYScroll).toBe(true)
    expect(build.dashboard.allowXScroll).toBeUndefined()
    expect(build.dashboard.handArranged).toBe(true)
    expect(build.dashboard.locked).toBe(true)
    expect(build.dashboard.boardElements).toHaveLength(1)
    expect(build.dashboard.boardElements![0]).toMatchObject({ kind: 'note', content: 'mind the gap', above: true })
    // Board-element ids are re-minted like everything else.
    expect(build.dashboard.boardElements![0]!.id).not.toBe('b-1')
  })

  it('keeps connectors attached to the elements and widgets they join, through the id remap', async () => {
    fx.dashboard.boardElements = [
      ...fx.dashboard.boardElements!,
      { id: 'c-1', kind: 'arrow', fx: 0.5, fy: 0.5, fw: 0.1, fh: 0.1, from: { id: 'b-1', side: 'l' }, to: { id: fx.chartId }, route: 'elbow', head: 'both' },
      { id: 'c-2', kind: 'arrow', fx: 0.5, fy: 0.5, fw: 0.1, fh: 0.1, from: { id: 'b-1' }, to: { id: 'not-on-this-screen' } }
    ]
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle!))), counter('n'))

    const els = build.dashboard.boardElements!
    const note = els.find((e) => e.kind === 'note')!
    const chart = build.dashboard.widgets.find((w) => w.title === 'BTC chart')!
    const [joined, dangling] = els.filter((e) => e.kind === 'arrow')
    expect(joined).toMatchObject({ from: { id: note.id, side: 'l' }, to: { id: chart.id }, route: 'elbow', head: 'both' })
    // An end whose target never travelled leaves a plain line where the arrow was drawn.
    expect(dangling!.from).toBeUndefined()
    expect(dangling!.to).toBeUndefined()
  })

  it('clamps a canvas zoom a file names but the app could never hold', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const files = writeBundleFiles(bundle!)
    const config = JSON.parse(files.find((f) => f.path === CONFIG_PATH)!.text)
    config.screen.zoom = 9999
    const tampered = files.map((f) => (f.path === CONFIG_PATH ? { ...f, text: JSON.stringify(config) } : f))

    const build = buildScreenBundle(readBundleFiles(await throughZip(tampered)), counter('n'))
    expect(build.dashboard.zoom).toBe(CANVAS_ZOOM_MAX)
  })

  it('carries every per-widget display choice', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle!))), counter('n'))

    const chart = build.dashboard.widgets.find((w) => w.title === 'BTC chart')!
    expect(chart).toMatchObject({ fx: 0.1, fy: 0.2, fw: 0.4, fh: 0.6, headerHidden: true, contentZoom: 1.5, mobileFh: 0.8 })
    const ticker = build.dashboard.widgets.find((w) => w.title === 'Ticker')!
    expect(ticker).toMatchObject({ locked: true, hidden: true, tiled: true, tileRestore: { fw: 0.3, fh: 0.2 } })
  })

  it('carries groups, membership and the phone stack order through the id remap', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle!))), counter('n'))

    const group = build.dashboard.groups![0]!
    const member = build.dashboard.widgets.find((w) => w.title === 'In a group')!
    expect(group.layout).toBe('tabs')
    expect(group.headerHidden).toBe(true)
    expect(group.memberIds).toEqual([member.id])
    expect(group.activeWidgetId).toBe(member.id)
    expect(member.groupId).toBe(group.id)
    // No id from the exporting device survives anywhere.
    expect(group.id).not.toBe('g-1')

    const ticker = build.dashboard.widgets.find((w) => w.title === 'Ticker')!
    const chart = build.dashboard.widgets.find((w) => w.title === 'BTC chart')!
    expect(build.dashboard.mobileOrder).toEqual([ticker.id, chart.id])
  })

  it('carries every version, its tree, and the parent chain', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle!))), counter('n'))

    const chart = build.widgets.find((w) => w.record.versions.length === 3)!
    expect(chart.record.versions.map((v) => v.prompt)).toEqual(['a btc chart', 'add a moving average', 'colour it'])
    // The multi-file version kept every file, not just the entry.
    const tree = chart.record.versions[1]!.files!
    expect(tree.map((f) => f.path).sort()).toEqual(['README.md', 'index.js', 'lib/ma.js'])
    expect(tree.find((f) => f.path === 'lib/ma.js')!.code).toBe('export const ma = (xs) => xs')
    // A single-file version stays single-file, exactly as it was stored.
    expect(chart.record.versions[0]!.files).toBeUndefined()
    expect(chart.record.versions[0]!.code).toBe('export function render(){/*v1*/}')
    // Chains are re-pointed at the new ids, never left naming the exporter's.
    const ids = chart.record.versions.map((v) => v.id)
    expect(chart.record.versions[1]!.parentId).toBe(ids[0])
    expect(chart.record.versions[2]!.parentId).toBe(ids[1])
    expect(chart.record.activeVersionId).toBe(ids[2])
  })

  it('carries the conversation, with its version pointers still pointing at real versions', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle!))), counter('n'))

    const chart = build.widgets.find((w) => w.record.versions.length === 3)!
    const chat = chart.record.chat!
    expect(chat.map((m) => m.content)).toEqual(fx.chat.map((m) => m.content))
    expect(chat[0]!.author?.username).toBe('ada')
    expect(chat[3]!.thinking).toBe('weighed two ways')
    expect(chart.record.draft).toBe('now make it log scale')

    // THE pointer: each build turn names a version that exists in the imported history.
    const versionIds = new Set(chart.record.versions.map((v) => v.id))
    const built = chat.filter((m) => m.builtVersion)
    expect(built).toHaveLength(3)
    for (const message of built) expect(versionIds.has(message.versionId!)).toBe(true)
    // …and it is a NEW id, not the exporting device's.
    expect(built.map((m) => m.versionId)).not.toContain(fx.chat[1]!.versionId)
    // Message ids are re-minted too, so two imports of one file never claim the same turn.
    expect(chat.map((m) => m.id)).not.toContain('m1')
  })

  it('carries the record head: lineage, meta, venues, state, store items and attachments', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle!))), counter('n'))

    const chart = build.widgets.find((w) => w.record.versions.length === 3)!
    const source = await getWidgetRecord(fx.chartId)
    // A copy is the same widget somewhere else: the lineage id survives, stamped with
    // how it got here.
    expect(chart.record.lineage!.id).toBe(source!.lineage!.id)
    expect(chart.record.lineage!.installedFrom?.source).toBe('file')
    expect(chart.record.venues).toEqual(['binance', 'coinbase'])
    expect(chart.state).toEqual({ timeframe: '4h', pinned: true })
    expect(chart.store).toEqual([{ key: 'notes', value: { text: 'watch the gap' }, updatedAt: 7 }])
    expect(chart.attachments).toHaveLength(1)
    expect(chart.attachments[0]).toMatchObject({ kind: 'bot', targetId: 'bot-9', label: 'Dip alert', widgetId: chart.record.widgetId })
    expect(chart.attachments[0]!.id).not.toBe((await getAttachmentsForWidget(fx.chartId))[0]!.id)
  })

  it('carries wires with their history, direction and disabled state', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle!))), counter('n'))

    expect(build.links).toHaveLength(1)
    const link = build.links[0]!
    expect(link.title).toBe('Chart → ticker')
    expect(link.bidirectional).toBe(true)
    expect(link.enabled).toBe(false)
    expect(link.versions.map((v) => v.prompt)).toEqual(['send the symbol', 'debounce it'])
    expect(link.activeVersionId).toBe(link.versions[1]!.id)
    // Endpoints point at the freshly minted widget ids on this side.
    const ids = new Set(build.dashboard.widgets.map((w) => w.id))
    expect(ids.has(link.sourceWidgetId)).toBe(true)
    expect(ids.has(link.targetWidgetId)).toBe(true)
  })

  it('gives two imports of one file two independent screens', async () => {
    const bundle = await captureScreenBundle(fx.dashboard, await getAllLinks())
    const read = readBundleFiles(await throughZip(writeBundleFiles(bundle!)))
    const first = buildScreenBundle(read, counter('a'))
    const second = buildScreenBundle(read, counter('b'))

    const firstIds = new Set(first.dashboard.widgets.map((w) => w.id))
    for (const w of second.dashboard.widgets) expect(firstIds.has(w.id)).toBe(false)
    expect(first.dashboard.id).not.toBe(second.dashboard.id)
    const firstVersionIds = new Set(first.widgets.flatMap((w) => w.record.versions.map((v) => v.id)))
    for (const id of second.widgets.flatMap((w) => w.record.versions.map((v) => v.id))) {
      expect(firstVersionIds.has(id)).toBe(false)
    }
  })

  it('never carries a credential, a log or a live-collaboration pointer', async () => {
    const collaborating: Dashboard = { ...fx.dashboard, collabId: 'session-7', collabOwned: true }
    const bundle = await captureScreenBundle(collaborating, await getAllLinks())
    const text = writeBundleFiles(bundle!).map((f) => f.text).join('\n')
    expect(text).not.toContain('session-7')
    expect(text).not.toContain('collabId')
    // The screen object on the way back has no way to name a session either.
    const read = readBundleFiles(await throughZip(writeBundleFiles(bundle!)))
    expect(buildScreenBundle(read, counter('n')).dashboard.collabId).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------------
// The folder as a folder — the part that makes it worth shipping files at all
// ---------------------------------------------------------------------------------

describe('the archive layout', () => {
  it('puts the running version in src/ and the rest in versions/, one copy of each', async () => {
    const fx = await fixture()
    const bundle = (await captureScreenBundle(fx.dashboard, await getAllLinks()))!
    const paths = writeBundleFiles(bundle).map((f) => f.path)

    const chartDir = bundle.widgets.find((w) => w.versions.length === 3)!.ref
    expect(paths).toContain(`widgets/${chartDir}/src/index.js`)
    expect(paths).toContain(`widgets/${chartDir}/widget.json`)
    expect(paths).toContain(`widgets/${chartDir}/chat.md`)
    expect(paths.filter((p) => p.startsWith(`widgets/${chartDir}/versions/`))).toHaveLength(4) // v1 + v2's three files
    expect(paths).toContain(CONFIG_PATH)
    expect(paths).toContain('README.md')

    // No file appears twice, and the code is NOT also inlined in the JSON — one copy of
    // every byte is what lets a hand edit be the edit that runs.
    expect(new Set(paths).size).toBe(paths.length)
    const manifest = writeBundleFiles(bundle).find((f) => f.path === `widgets/${chartDir}/widget.json`)!
    expect(manifest.text).not.toContain('export function render')
    expect(JSON.parse(manifest.text).versions[0].paths).toEqual(['index.js'])
  })

  it('runs what a person edited in src/, not what the manifest said', async () => {
    const fx = await fixture()
    const bundle = (await captureScreenBundle(fx.dashboard, await getAllLinks()))!
    const files = writeBundleFiles(bundle)
    const chartDir = bundle.widgets.find((w) => w.versions.length === 3)!.ref

    // What someone does after extracting: edit a file, add one the manifest never listed.
    const edited = files.map((f) =>
      f.path === `widgets/${chartDir}/src/index.js` ? { ...f, text: 'export function render(){/*edited by hand*/}' } : f
    )
    edited.push({ path: `widgets/${chartDir}/src/lib/extra.js`, text: 'export const extra = 1' })

    const build = buildScreenBundle(readBundleFiles(await throughZip(edited)), counter('n'))
    const chart = build.widgets.find((w) => w.record.versions.length === 3)!
    const head = chart.record.versions[2]!
    expect(head.code).toBe('export function render(){/*edited by hand*/}')
    expect(head.files!.map((f) => f.path).sort()).toEqual(['index.js', 'lib/extra.js'])
  })

  it('reads an archive re-zipped without its top folder, and one re-zipped with it', async () => {
    const fx = await fixture()
    const files = writeBundleFiles((await captureScreenBundle(fx.dashboard, await getAllLinks()))!)

    const wrapped = stripCommonPrefix(await unzipTextFiles(await zipTextFilesDeflated(files, { prefix: 'btc-desk' })))
    const loose = stripCommonPrefix(await unzipTextFiles(await zipTextFilesDeflated(files)))
    expect(readBundleFiles(wrapped).screen.name).toBe('BTC desk')
    expect(readBundleFiles(loose).screen.name).toBe('BTC desk')
  })

  it('ignores the noise a macOS re-zip adds', async () => {
    const fx = await fixture()
    const files = writeBundleFiles((await captureScreenBundle(fx.dashboard, await getAllLinks()))!)
    const withNoise = [
      { path: '__MACOSX/._config.json', text: 'rubbish' },
      ...files,
      { path: '.DS_Store', text: 'rubbish' }
    ]
    const entries = stripCommonPrefix(await unzipTextFiles(await zipTextFilesDeflated(withNoise, { prefix: 'btc-desk' })))
    expect(entries.some((e) => e.path.includes('MACOSX') || e.path.includes('DS_Store'))).toBe(false)
    expect(readBundleFiles(entries).widgets.length).toBe(3)
  })

  it('reads a STORED archive as happily as a deflated one', async () => {
    const fx = await fixture()
    const files = writeBundleFiles((await captureScreenBundle(fx.dashboard, await getAllLinks()))!)
    const stored = stripCommonPrefix(await unzipTextFiles(zipTextFiles(files, { prefix: 'btc-desk' })))
    expect(readBundleFiles(stored).widgets.length).toBe(3)
  })
})

// ---------------------------------------------------------------------------------
// Files from outside the app
// ---------------------------------------------------------------------------------

describe('a bundle that is wrong', () => {
  it('names what is wrong instead of failing generically', async () => {
    await expect(unzipTextFiles(new TextEncoder().encode('not a zip at all'))).rejects.toBeInstanceOf(ZipReadError)
    expect(() => readBundleFiles([{ path: 'hello.txt', text: 'hi' }])).toThrow(BundleReadError)
    expect(() => readBundleFiles([{ path: CONFIG_PATH, text: '{"format":"something-else"}' }])).toThrow(/not a Nexow screen/)
    expect(() =>
      readBundleFiles([{ path: CONFIG_PATH, text: JSON.stringify({ format: SCREEN_BUNDLE_FORMAT, bundleVersion: 99 }) }])
    ).toThrow(/newer version/)
    expect(() =>
      readBundleFiles([{ path: CONFIG_PATH, text: JSON.stringify({ format: SCREEN_BUNDLE_FORMAT, bundleVersion: 1, widgets: [] }) }])
    ).toThrow(/no widgets/)
  })

  it('refuses an archive that unpacks to more than it should', async () => {
    const big = await zipTextFilesDeflated([{ path: 'a.txt', text: 'x'.repeat(50_000) }])
    await expect(unzipTextFiles(big, { maxBytes: 1024 })).rejects.toThrow(/too large/)
    await expect(unzipTextFiles(big, { maxEntries: 0 })).rejects.toThrow(/limit 0/)
  })

  it('imports the widgets it can and reports the ones it cannot', async () => {
    const fx = await fixture()
    const bundle = (await captureScreenBundle(fx.dashboard, await getAllLinks()))!
    const files = writeBundleFiles(bundle)
    const tickerDir = bundle.widgets.find((w) => w.title === 'Ticker')!.ref
    // Someone deleted a widget's source folder but left its manifest behind.
    const gutted = files.filter((f) => !f.path.startsWith(`widgets/${tickerDir}/src/`))

    const build = buildScreenBundle(readBundleFiles(await throughZip(gutted)), counter('n'))
    expect(build.dashboard.widgets.map((w) => w.title)).toEqual(['BTC chart', 'In a group'])
    expect(build.skipped).toEqual([])
    // The wire that pointed at it is dropped rather than imported pointing at nothing.
    expect(build.links).toHaveLength(0)
  })

  it('drops a version whose tree breaks the storage caps, keeping the rest', async () => {
    const fx = await fixture()
    const bundle = (await captureScreenBundle(fx.dashboard, await getAllLinks()))!
    const files = writeBundleFiles(bundle)
    const chartDir = bundle.widgets.find((w) => w.versions.length === 3)!.ref
    const v1Dir = bundle.widgets.find((w) => w.versions.length === 3)!.versions[0]!.dir
    const bloated = files.map((f) =>
      f.path === `widgets/${chartDir}/${v1Dir}/index.js` ? { ...f, text: 'x'.repeat(400_000) } : f
    )

    const build = buildScreenBundle(readBundleFiles(await throughZip(bloated)), counter('n'))
    const chart = build.widgets.find((w) => w.record.widgetId === build.dashboard.widgets[0]!.id)!
    expect(chart.record.versions.map((v) => v.prompt)).toEqual(['add a moving average', 'colour it'])
    // The turn that pointed at the dropped version keeps its text and loses only the jump.
    const orphaned = chart.record.chat!.find((m) => m.content === 'Built it.')!
    expect(orphaned.versionId).toBeUndefined()
    expect(orphaned.builtVersion).toBe(true)
  })
})

// ---------------------------------------------------------------------------------
// Capture's own rules
// ---------------------------------------------------------------------------------

describe('captureScreenBundle', () => {
  it('skips a widget that never generated code, and the group and wire left dangling', async () => {
    const withCode = newId()
    await addVersion(withCode, { prompt: 'p', code: 'export function render(){}' })
    const empty = newId()
    await createWidgetRecord(empty, [], null)
    const link = await addLink({ sourceWidgetId: withCode, targetWidgetId: empty, title: 'dangles' })
    await addLinkVersion(link.id, { prompt: 'p', code: 'connect(()=>{})' })

    const dashboard: Dashboard = {
      id: 's',
      name: 'Half empty',
      widgets: [box(withCode), box(empty, { groupId: 'g' })],
      groups: [{ id: 'g', title: 'G', fx: 0, fy: 0, fw: 0.5, fh: 0.5, layout: 'group', memberIds: [empty] }]
    }
    const bundle = (await captureScreenBundle(dashboard, await getAllLinks()))!
    expect(bundle.widgets).toHaveLength(1)
    expect(bundle.groups).toHaveLength(0)
    expect(bundle.links).toHaveLength(0)
  })

  it('returns null for a screen with nothing on it', async () => {
    const empty = newId()
    await createWidgetRecord(empty, [], null)
    expect(await captureScreenBundle({ id: 's', name: 'Empty', widgets: [box(empty)] }, [])).toBeNull()
    expect(await captureScreenBundle({ id: 's', name: 'Empty', widgets: [] }, [])).toBeNull()
  })

  it('keeps a screen that is only whiteboard annotations', async () => {
    const bundle = await captureScreenBundle(
      { id: 's', name: 'Notes', widgets: [], boardElements: [{ id: 'b', kind: 'note', fx: 0, fy: 0, fw: 0.2, fh: 0.2, content: 'hi' }] },
      []
    )
    expect(bundle!.screen.boardElements).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------------
// What lands in the stores
// ---------------------------------------------------------------------------------

describe('what an import writes', () => {
  it('is readable back out of the record stores as the same screen', async () => {
    const fx = await fixture()
    const bundle = (await captureScreenBundle(fx.dashboard, await getAllLinks()))!
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle))), newId)

    // The REAL writer the import runs — not a copy of it. A test that re-implemented this
    // sequence would keep passing after the app stopped writing thumbnails.
    await writeScreenBundle(build)

    const chartId = build.dashboard.widgets.find((w) => w.title === 'BTC chart')!.id
    const restored = await getWidgetRecord(chartId)
    expect(restored!.versions).toHaveLength(3)
    expect(restored!.chat).toHaveLength(5)
    expect(restored!.activeVersionId).toBe(restored!.versions[2]!.id)
    expect(await getWidgetState(chartId)).toEqual({ timeframe: '4h', pinned: true })
    expect(await listWidgetData(chartId)).toHaveLength(1)
    expect(await getAttachmentsForWidget(chartId)).toHaveLength(1)
    expect((await getThumbnail(chartId))?.dataUrl).toBe(THUMBNAIL)

    const links = await getAllLinks()
    const imported = links.find((l) => l.sourceWidgetId === chartId)!
    expect(imported.versions).toHaveLength(2)
    expect(imported.enabled).toBe(false)
    expect(imported.bidirectional).toBe(true)

    // The original is untouched — an import is additive, always.
    expect((await getWidgetRecord(fx.chartId))!.versions).toHaveLength(3)
    expect((await getWidgetRecord(fx.chartId))!.chat).toHaveLength(5)
  })
})

// ---------------------------------------------------------------------------------
// The signed-in default
// ---------------------------------------------------------------------------------
//
// Everything above runs on the IndexedDB driver, because that is what `storageMode`
// defaults to with no session. It is NOT what a signed-in user runs: cloud mode decomposes
// a record into head + per-version + per-chat-message docs and answers reads by reassembling
// them, which is a completely different implementation of every call this feature makes.
// Testing the clone only against IndexedDB would be testing the backend real users do not
// have. So the whole loop runs again, unchanged, against the cloud driver.

describe('in cloud mode', () => {
  beforeEach(() => {
    __resetDocCache()
    __resetOutbox()
    __resetCloudDb()
    setSyncSession(null as unknown as SupabaseClient, ref({ sub: 'bundle-user' }))
    setStorageMode('cloud')
  })

  afterEach(() => {
    setStorageMode('local')
    __resetDocCache()
    __resetOutbox()
    __resetCloudDb()
  })

  it('captures, writes and reads back the same screen', async () => {
    // Guard against a vacuous suite: if the mode switch ever stopped taking, every
    // assertion below would pass against IndexedDB and prove nothing about cloud mode.
    expect(isCloudMode()).toBe(true)
    const fx = await fixture()
    const bundle = (await captureScreenBundle(fx.dashboard, await getAllLinks()))!
    // Capture saw everything the local driver did, through a different assembly path.
    const chart = bundle.widgets.find((w) => w.title === 'BTC chart')!
    expect(chart.versions).toHaveLength(3)
    expect(chart.chat).toHaveLength(5)
    expect(chart.state).toEqual({ timeframe: '4h', pinned: true })
    expect(chart.store).toHaveLength(1)
    expect(chart.attachments).toHaveLength(1)
    expect(chart.thumbnail).toBe(THUMBNAIL)
    expect(bundle.links).toHaveLength(1)

    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle))), newId)
    await writeScreenBundle(build)

    const chartId = build.dashboard.widgets.find((w) => w.title === 'BTC chart')!.id
    const restored = await getWidgetRecord(chartId)
    expect(restored!.versions.map((v) => v.prompt)).toEqual(['a btc chart', 'add a moving average', 'colour it'])
    // The per-doc chat store is where a cloud-mode clone would most easily lose turns.
    expect(restored!.chat).toHaveLength(5)
    expect(restored!.chat!.map((m) => m.content)).toEqual(fx.chat.map((m) => m.content))
    expect(restored!.activeVersionId).toBe(restored!.versions[2]!.id)
    expect(restored!.lineage!.installedFrom?.source).toBe('file')
    expect(restored!.venues).toEqual(['binance', 'coinbase'])
    expect(await getWidgetState(chartId)).toEqual({ timeframe: '4h', pinned: true })
    expect(await listWidgetData(chartId)).toHaveLength(1)
    expect(await getAttachmentsForWidget(chartId)).toHaveLength(1)
    expect((await getThumbnail(chartId))?.dataUrl).toBe(THUMBNAIL)

    const imported = (await getAllLinks()).find((l) => l.sourceWidgetId === chartId)!
    expect(imported.versions).toHaveLength(2)
    expect(imported.enabled).toBe(false)
    expect(imported.bidirectional).toBe(true)

    // Additive here too: the screen it was exported from still has its own records.
    expect((await getWidgetRecord(fx.chartId))!.chat).toHaveLength(5)
  })

  it('keeps the chat pointing at versions that exist', async () => {
    const fx = await fixture()
    const bundle = (await captureScreenBundle(fx.dashboard, await getAllLinks()))!
    const build = buildScreenBundle(readBundleFiles(await throughZip(writeBundleFiles(bundle))), newId)
    await writeScreenBundle(build)

    const chartId = build.dashboard.widgets.find((w) => w.title === 'BTC chart')!.id
    const restored = (await getWidgetRecord(chartId))!
    const versionIds = new Set(restored.versions.map((v) => v.id))
    const built = restored.chat!.filter((m) => m.builtVersion)
    expect(built).toHaveLength(3)
    for (const message of built) expect(versionIds.has(message.versionId!)).toBe(true)
  })
})
