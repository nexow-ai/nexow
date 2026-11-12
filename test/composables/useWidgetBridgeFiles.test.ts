// The ctx.files handler of the widget bridge (sandbox-v44). The pointer model is covered in
// test/widgets/assets.test.ts; this file checks the WIRING:
//
//   * paths resolve against the tree the frame is RUNNING — display path or pointer path —
//     and a missing one names what the widget does hold;
//   * bytes cross as a TRANSFERRED ArrayBuffer (third postMessage argument), never base64;
//   * a URL the frame can load is handed over as-is, a host blob: URL as bytes instead;
//   * every write (add / save / remove) is refused unless the host says it is writable;
//   * open() asks the host for its viewer.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ connections: { value: {} }, ensureLoaded: async () => {}, runtimeConnFor: () => null })
}))
vi.mock('~/composables/widgets/useWidgetConnections', () => ({
  useWidgetConnections: () => ({ record: vi.fn(), clear: vi.fn() })
}))
vi.mock('~/composables/widgets/useWidgetDataCalls', () => ({
  useWidgetDataCalls: () => ({ record: vi.fn(), list: () => [], clear: vi.fn() })
}))
vi.mock('~/connections/dataHub', () => ({ hubSubscribe: () => () => {}, hubHistory: vi.fn(async () => []) }))
vi.mock('~/composables/links/useWidgetBus', () => ({
  useWidgetBus: () => ({
    registerBridge: vi.fn(() => vi.fn()),
    unregisterBridge: vi.fn(),
    registerLink: vi.fn(),
    unregisterLink: vi.fn(),
    publish: vi.fn(),
    emitFromLink: vi.fn()
  })
}))
vi.mock('~/widgets/db', () => ({
  getWidgetState: vi.fn(async () => ({})),
  setWidgetState: vi.fn(async () => {}),
  getWidgetRecord: vi.fn(async () => null)
}))

const store = vi.hoisted(() => ({
  url: vi.fn(async () => 'https://storage.example/signed/report.pdf' as string | null),
  bytes: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
  put: vi.fn()
}))
vi.mock('~/widgets/assetStore', async (orig) => ({
  ...(await orig<typeof import('~/widgets/assetStore')>()),
  assetUrl: store.url,
  assetBytes: store.bytes,
  putAsset: store.put
}))
const commit = vi.hoisted(() => ({ fn: vi.fn() }))
vi.mock('~/widgets/assetCommit', () => ({ commitAssetChange: commit.fn }))

import { useWidgetBridge } from '~/composables/widgets/useWidgetBridge'
import { widgetTheme } from '~/widgets/theme'
import { makeAssetPointer, serializePointer } from '~/widgets/assets'

const OWNER = '11111111-2222-3333-4444-555555555555'
const pointer = makeAssetPointer({ name: 'Q3 report.pdf', ext: 'pdf', size: 3, sha256: 'a'.repeat(64), owner: OWNER })
const TREE = [
  { path: 'index.js', code: 'export async function render(ctx){}' },
  { path: 'assets/report.pdf.json', code: serializePointer(pointer) }
]

function makeBridge(opts: { writable?: boolean } = {}) {
  const win = { postMessage: vi.fn() }
  const iframe = { contentWindow: win, getBoundingClientRect: () => ({ left: 0, top: 0 }) } as unknown as HTMLIFrameElement
  const onOpenFile = vi.fn()
  const bridge = useWidgetBridge({
    iframe: () => iframe,
    widgetId: () => 'w-files',
    files: () => TREE,
    theme: () => widgetTheme(false),
    onContextMenu: vi.fn(),
    onFocus: vi.fn(),
    onShortcutKey: vi.fn(),
    onLog: vi.fn(),
    onEmbed: vi.fn(),
    filesWritable: () => !!opts.writable,
    onOpenFile
  })
  const send = (reqId: number, method: string, params: Record<string, unknown> = {}) =>
    bridge.onMessage({ source: win, data: { __nexow: true, type: 'files:request', reqId, method, params } } as unknown as MessageEvent)
  const reply = async (reqId: number) => {
    await vi.waitFor(() => {
      expect(win.postMessage.mock.calls.some((c) => (c[0] as Record<string, unknown>).type === 'files:response' && (c[0] as Record<string, unknown>).reqId === reqId)).toBe(true)
    })
    return win.postMessage.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>).type === 'files:response' && (c[0] as Record<string, unknown>).reqId === reqId
    )! as [{ result?: unknown; error?: string }, string, Transferable[]?]
  }
  return { send, reply, onOpenFile }
}

beforeEach(() => {
  vi.clearAllMocks()
  store.url.mockResolvedValue('https://storage.example/signed/report.pdf')
})

describe('ctx.files over the bridge', () => {
  it('lists the files by display path, never as pointers', async () => {
    const b = makeBridge()
    b.send(1, 'list')
    const [msg] = await b.reply(1)
    expect(msg.result).toEqual([{ path: 'assets/report.pdf', name: 'Q3 report.pdf', kind: 'pdf', mime: 'application/pdf', size: 3 }])
  })

  it('hands over a loadable URL as-is, and a host blob: URL as transferred bytes', async () => {
    const b = makeBridge()
    b.send(2, 'url', { path: 'assets/report.pdf' })
    expect((await b.reply(2))[0].result).toEqual({ url: 'https://storage.example/signed/report.pdf' })

    store.url.mockResolvedValueOnce('blob:https://app.example/1234')
    b.send(3, 'url', { path: 'assets/report.pdf.json' })
    const [msg, , transfer] = await b.reply(3)
    expect((msg.result as { bytes: ArrayBuffer }).bytes).toBeInstanceOf(ArrayBuffer)
    expect(transfer?.length).toBe(1)
  })

  it('reads bytes as a transferred ArrayBuffer', async () => {
    const b = makeBridge()
    b.send(4, 'read', { path: 'assets/report.pdf' })
    const [msg, origin, transfer] = await b.reply(4)
    expect(origin).toBe('*')
    expect(transfer).toEqual([(msg.result as { bytes: ArrayBuffer }).bytes])
  })

  it('names what the widget holds when a path is wrong', async () => {
    const b = makeBridge()
    b.send(5, 'read', { path: 'assets/nope.pdf' })
    expect((await b.reply(5))[0].error).toMatch(/no file at "assets\/nope.pdf".*assets\/report\.pdf/)
  })

  it('refuses every write where the host is not writable', async () => {
    const b = makeBridge({ writable: false })
    b.send(6, 'save', { path: 'out.csv', blob: new Blob(['a,b']) })
    b.send(7, 'remove', { path: 'assets/report.pdf' })
    b.send(8, 'add', { files: [new File(['x'], 'a.png', { type: 'image/png' })] })
    for (const id of [6, 7, 8]) expect((await b.reply(id))[0].error).toMatch(/owner's own dashboard/)
    expect(commit.fn).not.toHaveBeenCalled()
    expect(store.put).not.toHaveBeenCalled()
  })

  it('saves a produced file under assets/ on the running version', async () => {
    const b = makeBridge({ writable: true })
    const saved = makeAssetPointer({ name: 'out.csv', ext: 'csv', size: 3, sha256: 'c'.repeat(64), owner: OWNER })
    store.put.mockResolvedValueOnce(saved)
    commit.fn.mockResolvedValueOnce({ files: [...TREE, { path: 'assets/out.csv.json', code: serializePointer(saved) }], error: null })
    b.send(9, 'save', { path: 'out.csv', blob: new Blob(['a,b']) })
    const [msg] = await b.reply(9)
    expect(msg.result).toMatchObject({ path: 'assets/out.csv', kind: 'excel' })
    expect(commit.fn).toHaveBeenCalledWith('w-files', { put: [{ path: 'assets/out.csv.json', pointer: saved }] })
  })

  it('refuses to save a type a widget cannot hold', async () => {
    const b = makeBridge({ writable: true })
    b.send(10, 'save', { path: 'notes.exe', blob: new Blob(['x']) })
    expect((await b.reply(10))[0].error).toMatch(/must end in a file type/)
  })

  it('opens the host viewer', async () => {
    const b = makeBridge()
    b.send(11, 'open', { path: 'assets/report.pdf', edit: true })
    await b.reply(11)
    expect(b.onOpenFile).toHaveBeenCalledWith('assets/report.pdf', true)
  })
})
