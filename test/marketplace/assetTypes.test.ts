// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  originFromInstall,
  originFromOwnPost,
  parseAssetPreview,
  parseBotArtifact,
  parseInstallResult,
  parseScreenArtifact,
  parseScreenPayload,
  parseWorkspaceArtifact,
  screenBoxes,
  screenPreviewOf
} from '~/marketplace/assetTypes'

// Everything the server hands back is `Json`. These parsers are the narrowing seam:
// a malformed or hostile payload must come back null (or sanitized), never crash a
// card mid-render.

const widget = (over: Record<string, unknown> = {}) => ({
  ref: 'w1',
  title: 'Price',
  fx: 0,
  fy: 0,
  fw: 0.5,
  fh: 0.5,
  code: 'export function render(){}',
  ...over
})

const bot = (over: Record<string, unknown> = {}) => ({
  kind: 'bot',
  title: 'BTC alert',
  processor: 'threshold',
  source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
  params: { op: 'gt', value: 100000 },
  signal: { topic: 'alert' },
  schedule: '15m',
  delivery: ['notify'],
  ...over
})

describe('parseScreenPayload', () => {
  it('parses a well-formed screen', () => {
    const parsed = parseScreenPayload({
      title: 'Desk',
      widgets: [widget()],
      groups: [],
      links: [],
      allowYScroll: true
    })
    expect(parsed).toMatchObject({ title: 'Desk', allowYScroll: true })
    expect(parsed!.widgets).toHaveLength(1)
  })

  it('rejects a payload with no widgets and no groups', () => {
    expect(parseScreenPayload({ title: 'Empty', widgets: [], groups: [] })).toBeNull()
    expect(parseScreenPayload(null)).toBeNull()
    expect(parseScreenPayload('nope')).toBeNull()
    expect(parseScreenPayload([])).toBeNull()
  })

  it('parses whiteboard board elements and drops malformed ones', () => {
    const parsed = parseScreenPayload({
      title: 'Board',
      widgets: [],
      groups: [],
      boardElements: [
        { id: 'be1', kind: 'rect', fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.4, content: 'Zone', color: '#ef4444', above: true, filled: false, dir: 'dd' },
        { id: 'be2', kind: 'volcano', fx: 0, fy: 0, fw: 0.1, fh: 0.1 },
        { kind: 'text', fx: 0, fy: 0, fw: 0.1, fh: 0.1 },
        { id: 'be3', kind: 'line', fx: 'left', dir: 'sideways', fontSize: 'big' },
        { id: 'be4', kind: 'image', fx: 0.2, fy: 0.2, fw: 0.3, fh: 0.25, src: 'https://cdn.example/pic.png' },
        { id: 'be5', kind: 'video', fx: 0.5, fy: 0.5, fw: 0.3, fh: 0.2, src: 'https://cdn.example/clip.mp4' }
      ]
    })
    // Annotations alone keep the payload alive (a screen can be pure whiteboard).
    expect(parsed).not.toBeNull()
    expect(parsed!.boardElements!.map((e) => e.id)).toEqual(['be1', 'be3', 'be4', 'be5'])
    expect(parsed!.boardElements![0]).toEqual({
      id: 'be1', kind: 'rect', fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.4, content: 'Zone', color: '#ef4444', above: true, filled: false, dir: 'dd'
    })
    // Junk fields coerce to defaults / drop away.
    expect(parsed!.boardElements![1]).toEqual({ id: 'be3', kind: 'line', fx: 0, fy: 0, fw: 0.2, fh: 0.15 })
    expect(parsed!.boardElements![2]).toEqual({
      id: 'be4', kind: 'image', fx: 0.2, fy: 0.2, fw: 0.3, fh: 0.25, src: 'https://cdn.example/pic.png'
    })
    expect(parsed!.boardElements![3]).toEqual({
      id: 'be5', kind: 'video', fx: 0.5, fy: 0.5, fw: 0.3, fh: 0.2, src: 'https://cdn.example/clip.mp4'
    })
  })

  it('drops widgets without a ref and coerces junk geometry to defaults', () => {
    const parsed = parseScreenPayload({
      title: 7,
      widgets: [widget(), { title: 'no ref' }, widget({ ref: 'w2', fx: 'left', fw: null })],
      groups: 'junk',
      links: null
    })
    expect(parsed!.title).toBe('')
    expect(parsed!.widgets.map((w) => w.ref)).toEqual(['w1', 'w2'])
    expect(parsed!.widgets[1]).toMatchObject({ fx: 0, fw: 0.25 })
    expect(parsed!.groups).toEqual([])
    expect(parsed!.links).toEqual([])
  })

  it('normalizes an unknown group layout to the frozen one', () => {
    const parsed = parseScreenPayload({
      widgets: [widget()],
      groups: [{ ref: 'g1', title: 'G', memberRefs: ['w1', 5], layout: 'carousel' }]
    })
    expect(parsed!.groups[0]).toMatchObject({ layout: 'group', memberRefs: ['w1'] })
  })

  it('keeps a link enabled unless it says otherwise, and needs both endpoints', () => {
    const parsed = parseScreenPayload({
      widgets: [widget()],
      links: [
        { sourceRef: 'a', targetRef: 'b', code: 'c' },
        { sourceRef: 'a', code: 'c' },
        { sourceRef: 'a', targetRef: 'b', code: 'c', enabled: false }
      ]
    })
    expect(parsed!.links).toHaveLength(2)
    expect(parsed!.links[0]!.enabled).toBe(true)
    expect(parsed!.links[1]!.enabled).toBe(false)
  })
})

describe('parseScreenArtifact / parseWorkspaceArtifact', () => {
  it('requires the matching kind marker', () => {
    expect(parseScreenArtifact({ kind: 'widget', widgets: [widget()] })).toBeNull()
    expect(parseWorkspaceArtifact({ kind: 'screen', screens: [] })).toBeNull()
  })

  it('parses a workspace and drops empty screens', () => {
    const parsed = parseWorkspaceArtifact({
      kind: 'workspace',
      title: 'Trading',
      icon: 'TR',
      screens: [
        { title: 'One', widgets: [widget()] },
        { title: 'Empty', widgets: [] }
      ]
    })
    expect(parsed).toMatchObject({ kind: 'workspace', title: 'Trading', icon: 'TR' })
    expect(parsed!.screens).toHaveLength(1)
  })

  it('rejects a workspace with no usable screens', () => {
    expect(parseWorkspaceArtifact({ kind: 'workspace', title: 'X', screens: [] })).toBeNull()
  })
})

describe('screenBoxes', () => {
  it('draws free widgets and group boxes, but never group MEMBERS', () => {
    // A member's geometry is relative to its group's content area, so painting it on
    // the canvas frame would scatter it across the wireframe.
    const payload = parseScreenPayload({
      title: 'Desk',
      widgets: [widget(), widget({ ref: 'w2', groupRef: 'g1' })],
      groups: [{ ref: 'g1', title: 'Book', fx: 0.5, fy: 0.5, fw: 0.5, fh: 0.5, memberRefs: ['w2'] }]
    })!

    const boxes = screenBoxes(payload)
    expect(boxes).toHaveLength(2)
    expect(boxes.find((b) => b.title === 'Price')?.group).toBeUndefined()
    expect(boxes.find((b) => b.title === 'Book')?.group).toBe(true)
  })

  it('counts what a saved screen contains', () => {
    const payload = parseScreenPayload({
      title: 'Desk',
      widgets: [widget(), widget({ ref: 'w2' })],
      groups: [{ ref: 'g1', title: 'G', memberRefs: ['w2'] }],
      links: [{ sourceRef: 'w1', targetRef: 'w2', code: 'c' }]
    })!
    expect(screenPreviewOf(payload)).toMatchObject({
      title: 'Desk',
      widgetCount: 2,
      groupCount: 1,
      linkCount: 1
    })
  })
})

describe('parseAssetPreview', () => {
  it('passes a widget artifact through as-is (its card runs a live sandbox)', () => {
    const artifact = { kind: 'widget', title: 'W', versions: [], activeVersionId: null }
    expect(parseAssetPreview('widget', artifact)).toBe(artifact)
    expect(parseAssetPreview('widget', { kind: 'screen' })).toBeNull()
  })

  it('parses a screen wireframe and carries the asset id from a feed post', () => {
    const preview = parseAssetPreview('screen', {
      kind: 'screen',
      title: 'Desk',
      widgetCount: 3,
      groupCount: 1,
      linkCount: 0,
      boxes: [{ title: 'A', fx: 0, fy: 0, fw: 0.5, fh: 0.5, group: false }],
      assetId: 'asset-1'
    })
    expect(preview).toMatchObject({ kind: 'screen', widgetCount: 3, assetId: 'asset-1' })
  })

  it('parses a workspace wireframe, defaulting the screen count to what it got', () => {
    const preview = parseAssetPreview('workspace', {
      kind: 'workspace',
      title: 'Trading',
      screens: [{ title: 'One', widgetCount: 2, boxes: [] }]
    })
    expect(preview).toMatchObject({ kind: 'workspace', screenCount: 1 })
  })

  // The picture its publisher shipped (0213): an image data URL, never anything else.
  it('keeps a screen or workspace listing\'s picture, and nothing that is not one', () => {
    const PIC = 'data:image/jpeg;base64,c2hvdA=='
    expect(parseAssetPreview('screen', { kind: 'screen', title: 'D', boxes: [], thumbnail: PIC }))
      .toMatchObject({ thumbnail: PIC })
    expect(parseAssetPreview('workspace', { kind: 'workspace', title: 'W', screens: [], thumbnail: PIC }))
      .toMatchObject({ thumbnail: PIC })
    for (const bad of ['https://evil.example/a.jpg', 'data:text/html;base64,PGI+', 'data:image/svg+xml;base64,PHN2Zz4=', 42]) {
      expect(parseAssetPreview('screen', { kind: 'screen', title: 'D', boxes: [], thumbnail: bad })).not.toHaveProperty('thumbnail')
    }
  })

  it('parses a bot preview (its full payload) and carries the asset id', () => {
    const preview = parseAssetPreview('bot', { ...bot(), assetId: 'asset-9' })
    expect(preview).toMatchObject({ kind: 'bot', processor: 'threshold', assetId: 'asset-9' })
  })

  // The publish RPC stamps every preview with where it came from and what it costs.
  // A parser that keeps `assetId` but drops `locked` is the worst outcome available:
  // the card is confident enough to draw an Add button and wrong about whether the
  // person can use it, so the price arrives as a failed install.
  it('carries the listing stamps through EVERY kind, not just the ones that asked first', () => {
    const stamps = { assetId: 'asset-1', rootId: 'root-1', locked: true, priceUsdc: 25 }

    expect(parseAssetPreview('screen', { title: 'Desk', widgetCount: 2, boxes: [], ...stamps }))
      .toMatchObject(stamps)
    expect(parseAssetPreview('workspace', { title: 'Floor', screens: [], ...stamps }))
      .toMatchObject(stamps)
    expect(parseAssetPreview('bot', { ...bot(), ...stamps })).toMatchObject(stamps)
    expect(parseAssetPreview('theme', { title: 'Midnight', swatch: ['#000'], ...stamps }))
      .toMatchObject(stamps)
  })

  it('leaves a free listing unstamped rather than claiming it costs zero', () => {
    const preview = parseAssetPreview('screen', {
      title: 'Desk',
      widgetCount: 2,
      boxes: [],
      assetId: 'asset-1',
      priceUsdc: 0
    })!
    expect('priceUsdc' in preview).toBe(false)
    expect('locked' in preview).toBe(false)
  })

  it('ignores stamps of the wrong shape instead of trusting them', () => {
    const preview = parseAssetPreview('screen', {
      title: 'Desk',
      widgetCount: 1,
      boxes: [],
      rootId: 42,
      locked: 'yes',
      priceUsdc: '25'
    })!
    expect('rootId' in preview).toBe(false)
    expect('locked' in preview).toBe(false)
    expect('priceUsdc' in preview).toBe(false)
  })
})

describe('parseBotArtifact', () => {
  it('parses a well-formed bot payload', () => {
    const parsed = parseBotArtifact(bot())!
    expect(parsed).toMatchObject({
      kind: 'bot',
      title: 'BTC alert',
      processor: 'threshold',
      schedule: '15m',
      delivery: ['notify']
    })
    expect(parsed.source).toEqual({ provider: 'binance', symbol: 'BTCUSDT', interval: '1h' })
  })

  it('rejects a payload without a processor or a provider', () => {
    expect(parseBotArtifact(bot({ processor: '' }))).toBeNull()
    expect(parseBotArtifact(bot({ source: {} }))).toBeNull()
    expect(parseBotArtifact({ kind: 'widget' })).toBeNull()
    expect(parseBotArtifact(null)).toBeNull()
  })

  it('never reads private source fields, even from a hostile payload', () => {
    const parsed = parseBotArtifact(
      bot({
        source: {
          provider: 'oanda',
          connectionId: 'conn-1',
          account: 'acc-1',
          address: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
        }
      })
    )!
    expect(parsed.source).toEqual({ provider: 'oanda' })
  })

  it('defaults junk topic / schedule and coerces delivery to strings', () => {
    const parsed = parseBotArtifact(bot({ signal: {}, schedule: 7, delivery: ['bus', 42, null] }))!
    expect(parsed.signal.topic).toBe('alert')
    expect(parsed.schedule).toBe('15m')
    expect(parsed.delivery).toEqual(['bus'])
  })
})

describe('parseInstallResult + originFromInstall', () => {
  const raw = {
    assetId: 'a2',
    kind: 'screen',
    rootId: 'a1',
    parentId: 'a1',
    version: 2,
    authorId: 'u2',
    authorUsername: 'bob',
    originAuthorUsername: 'alice',
    title: 'Desk',
    description: 'A desk',
    category: 'markets',
    tags: ['btc', 5],
    connectors: ['binance'],
    publishedAt: '2026-07-20T10:00:00Z',
    payload: { kind: 'screen', title: 'Desk', widgets: [widget()], groups: [], links: [] }
  }

  it('narrows a well-formed install response', () => {
    const result = parseInstallResult(raw)!
    expect(result).toMatchObject({ assetId: 'a2', kind: 'screen', version: 2, authorUsername: 'bob' })
    expect(result.tags).toEqual(['btc'])
  })

  it('rejects responses missing the essentials', () => {
    expect(parseInstallResult(null)).toBeNull()
    // 'theme' IS a kind now — the guard rejects kinds this build cannot install.
    expect(parseInstallResult({ ...raw, kind: 'plugin' })).toBeNull()
    expect(parseInstallResult({ ...raw, assetId: 42 })).toBeNull()
    expect(parseInstallResult({ ...raw, payload: null })).toBeNull()
  })

  it('stamps the copy with the version it came from and who started the lineage', () => {
    const origin = originFromInstall(parseInstallResult(raw)!, 1_700_000_000_000)
    expect(origin).toEqual({
      kind: 'screen',
      assetId: 'a2',
      rootId: 'a1',
      version: 2,
      authorId: 'u2',
      authorUsername: 'bob',
      originAuthorUsername: 'alice',
      publishedAt: '2026-07-20T10:00:00Z',
      installedAt: 1_700_000_000_000
    })
  })
})

describe('originFromOwnPost', () => {
  it('stamps the community post without inventing a marketplace listing', () => {
    const origin = originFromOwnPost('post-1', { id: 'u1', username: 'ada' })
    expect(origin).toMatchObject({
      kind: 'widget',
      postId: 'post-1',
      authorId: 'u1',
      authorUsername: 'ada',
      originAuthorUsername: 'ada'
    })
    expect(origin.assetId).toBeUndefined()
    expect(origin.installedAt).toBeGreaterThan(0)
  })

  it('keeps an existing marketplace lineage when resharing to the feed', () => {
    const origin = originFromOwnPost(
      'post-2',
      { id: 'u1', username: 'ada' },
      {
        kind: 'widget',
        assetId: 'a1',
        rootId: 'r1',
        version: 3,
        authorUsername: 'ada',
        originAuthorUsername: 'ada',
        sourcePostId: 'imported',
        publishedAt: '2026-08-01T00:00:00Z',
        installedAt: 1
      }
    )
    expect(origin).toMatchObject({
      assetId: 'a1',
      rootId: 'r1',
      version: 3,
      postId: 'post-2',
      sourcePostId: 'imported',
      publishedAt: '2026-08-01T00:00:00Z'
    })
  })
})

// A screen widget's file tree is reader-controlled input that ends up as import-map keys
// inside the installer's sandbox, so every path is validated on the way in.
describe('parseScreenPayload — widget file trees', () => {
  const entry = "import { a } from './lib/a.js'\nexport function render(){}"
  const payload = (files: unknown) => parseScreenPayload({ title: 'Desk', widgets: [widget({ code: entry, files })], groups: [], links: [] })

  it('keeps a valid tree, normalised entry-first', () => {
    const parsed = payload([{ path: 'lib/a.js', code: 'export const a = 1' }, { path: 'index.js', code: entry }])
    expect(parsed!.widgets[0]!.files?.map((f) => f.path)).toEqual(['index.js', 'lib/a.js'])
  })

  it('drops invalid paths and a tree that collapses to one file', () => {
    const parsed = payload([{ path: 'index.js', code: entry }, { path: '../x.js', code: 'x' }, { path: '/abs.js', code: 'x' }, { path: 'a.exe', code: 'x' }])
    expect(parsed!.widgets[0]).not.toHaveProperty('files')
    expect(payload('nope')!.widgets[0]).not.toHaveProperty('files')
    expect(payload([{ path: 'index.js' }])!.widgets[0]).not.toHaveProperty('files')
  })
})

describe('parseBoardElements — connectors', () => {
  it('keeps a connector\'s ends, route and heads, and only on lines', async () => {
    const { parseBoardElements } = await import('~/marketplace/assetTypes')
    const [arrow, rect] = parseBoardElements([
      { id: 'c', kind: 'arrow', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: { id: 'w1', side: 'r' }, to: 'n1', route: 'elbow', head: 'both' },
      { id: 'r', kind: 'rect', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: 'a', to: 'b', route: 'zigzag' }
    ])
    expect(arrow).toMatchObject({ from: { id: 'w1', side: 'r' }, to: { id: 'n1' }, route: 'elbow', head: 'both' })
    expect(rect!.from).toBeUndefined()
    expect(rect!.route).toBeUndefined()
  })
})
