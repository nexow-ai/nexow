// The one place the Copilot's tools are wired to real app capabilities. The header
// of the source says it: the bodies moved here mechanically out of useCopilot so the
// Agents Test tab drives the SAME capabilities, and they "must stay behavior-identical
// for both callers". That makes this file a behaviour lock, not a smoke test — the
// rules worth breaking a build over are:
//
//   - createWidget's teardown rule. A widget agent that asks a CLARIFYING QUESTION
//     also returns `builtVersion: false`, and tearing the shell down there destroys
//     the question and the user's own turn with it. Only a run that persisted
//     nothing may remove the widget.
//   - createWidget hands the shell id back (onShell) BEFORE the slow build, so the
//     timeline can stream code instead of showing a spinner.
//   - a Link with no generated code routes nothing, so a failed generation must roll
//     the link back rather than leave a dead one behind.
//   - ids are validated across EVERY screen (links and refines span screens) while
//     layout tools act on the ACTIVE screen only.
//   - capability flags default to false, never undefined — the prompt renders them.
//
// Dashboards, the view mode and the order-confirm gate run for real; only the three
// collaborators that would reach the network (connections, the widget chat/codegen
// turn, and Link codegen) are faked.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Link } from '~/widgets/db/linkDb'

const connMock = vi.hoisted(() => ({
  cards: [] as {
    id: string
    name: string
    connected: boolean
    description?: string
    capabilities?: Record<string, boolean>
    spec?: unknown
  }[],
  connections: { value: {} as Record<string, { venueId: string }> },
  ensureLoadedCalls: 0,
  runtimeCalls: [] as { venueId: string, opts?: unknown }[]
}))

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    providerInfo: () => connMock.cards,
    connections: connMock.connections,
    runtimeConnFor: (venueId: string, opts?: unknown) => {
      connMock.runtimeCalls.push({ venueId, opts })
      return { venueId, opts }
    },
    ensureLoaded: async () => {
      connMock.ensureLoadedCalls++
      return 'hydrated'
    }
  })
}))

const chatMock = vi.hoisted(() => ({
  ids: [] as string[],
  sends: [] as string[],
  stops:0,
  titlePrompts: [] as string[],
  order: [] as string[],
  built: true,
  sendReturnsNull: false,
  title: '',
  titleThrows: false,
  error: { value: null as string | null },
  messages: { value: [] as { role: string, content: string, error?: boolean, options?: string[] }[] },
  /** When set, send() waits on it — a build still running. */
  hold: null as Promise<void> | null
}))

vi.mock('~/composables/widgets/useWidgetChat', () => ({
  useWidgetChat: (widgetId: () => string) => {
    chatMock.ids.push(widgetId())
    return {
      stop:()=>{chatMock.stops++},
      send: async (text: string) => {
        chatMock.sends.push(text)
        chatMock.order.push('send')
        if (chatMock.hold) await chatMock.hold
        chatMock.order.push('built')
        return chatMock.sendReturnsNull ? null : { builtVersion: chatMock.built }
      },
      generateTitle: async (prompt: string) => {
        chatMock.titlePrompts.push(prompt)
        if (chatMock.titleThrows) throw new Error('titling died')
        return chatMock.title
      },
      error: chatMock.error,
      messages: chatMock.messages
    }
  }
}))

const linksMock = vi.hoisted(() => ({
  links: { value: [] as Link[] },
  loadCalls: 0,
  createArgs: [] as Record<string, unknown>[],
  generateArgs: [] as { id: string, prompt: string }[],
  titlePrompts: [] as string[],
  renames: [] as { id: string, title: string }[],
  removed: [] as string[],
  saves: true,
  autoTitle: '',
  autoTitleThrows: false,
  error: { value: null as string | null },
  seq: 0
}))

vi.mock('~/composables/links/useLinks', () => ({
  useLinks: () => ({
    links: linksMock.links,
    load: async () => { linksMock.loadCalls++ },
    get: (id: string) => linksMock.links.value.find((l) => l.id === id),
    findBetween: (a: string, b: string) => linksMock.links.value.find((l) =>
      (l.sourceWidgetId === a && l.targetWidgetId === b) || (l.sourceWidgetId === b && l.targetWidgetId === a)),
    // UPSERT on the pair, like the real store.
    create: async (input: Record<string, unknown>) => {
      linksMock.createArgs.push(input)
      const existing = linksMock.links.value.find((l) =>
        (l.sourceWidgetId === input.sourceWidgetId && l.targetWidgetId === input.targetWidgetId) ||
        (l.sourceWidgetId === input.targetWidgetId && l.targetWidgetId === input.sourceWidgetId))
      if (existing) return existing
      const link = {
        id: `link-${++linksMock.seq}`,
        sourceWidgetId: String(input.sourceWidgetId),
        targetWidgetId: String(input.targetWidgetId),
        title: String(input.title ?? 'Untitled link'),
        enabled: true,
        bidirectional: !!input.bidirectional,
        versions: [],
        activeVersionId: null,
        createdAt: 0,
        updatedAt: 0
      } as Link
      linksMock.links.value = [...linksMock.links.value, link]
      return link
    },
    generate: async (id: string, prompt: string) => {
      linksMock.generateArgs.push({ id, prompt })
      return linksMock.saves ? { savedVersion: true } : null
    },
    generateTitle: async (prompt: string) => {
      linksMock.titlePrompts.push(prompt)
      if (linksMock.autoTitleThrows) throw new Error('titling died')
      return linksMock.autoTitle
    },
    rename: async (id: string, title: string) => {
      linksMock.renames.push({ id, title })
      linksMock.links.value = linksMock.links.value.map((l) => (l.id === id ? { ...l, title } : l))
    },
    remove: async (id: string) => {
      linksMock.removed.push(id)
      linksMock.links.value = linksMock.links.value.filter((l) => l.id !== id)
    },
    error: linksMock.error
  })
}))

import { useCopilotToolDeps } from '~/composables/copilot/useCopilotToolDeps'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { getWidgetState } from '~/widgets/db'
import { PROVIDERS, defaultProviderFor } from '~/connections'

type Dashboards = ReturnType<typeof useDashboards>
type Deps = ReturnType<ReturnType<typeof useCopilotToolDeps>['buildDeps']>

let dashboards: Dashboards
let toolDeps: ReturnType<typeof useCopilotToolDeps>
let deps: Deps
let screen: ReturnType<Dashboards['addDashboard']>

beforeEach(() => {
  connMock.cards = []
  connMock.connections.value = {}
  connMock.ensureLoadedCalls = 0
  connMock.runtimeCalls = []

  chatMock.ids = []
  chatMock.sends = []
  chatMock.stops=0
  chatMock.titlePrompts = []
  chatMock.order = []
  chatMock.built = true
  chatMock.sendReturnsNull = false
  chatMock.title = ''
  chatMock.titleThrows = false
  chatMock.error.value = null
  chatMock.messages.value = []
  chatMock.hold = null

  linksMock.links.value = []
  linksMock.loadCalls = 0
  linksMock.createArgs = []
  linksMock.generateArgs = []
  linksMock.titlePrompts = []
  linksMock.renames = []
  linksMock.removed = []
  linksMock.saves = true
  linksMock.autoTitle = ''
  linksMock.autoTitleThrows = false
  linksMock.error.value = null
  linksMock.seq = 0

  dashboards = useDashboards()
  dashboards.setCanvasSize(1200, 800)
  // useDashboards state is module-global; work on a screen of this case's own.
  screen = dashboards.addDashboard()
  toolDeps = useCopilotToolDeps()
  deps = toolDeps.buildDeps()
})

/** Add a widget to the active screen and hand back the live object. */
function addWidget(title?: string) {
  const id = dashboards.addWidget(screen.id)
  if (!id) throw new Error('fixture: addWidget refused')
  if (title) dashboards.updateWidget(screen.id, id, { title })
  const w = screen.widgets.find((x) => x.id === id)
  if (!w) throw new Error('fixture: widget vanished')
  return w
}

describe('connection surface', () => {
  it('defaults every capability flag to false rather than leaving it undefined', () => {
    connMock.cards = [{ id: 'mystery', name: 'Mystery', connected: true, description: 'a venue', spec: { x: 1 } }]

    const card = deps.providerInfo()[0]!
    expect(card.capabilities).toEqual({
      data: false, account: false, trading: false, query: false,
      vector: false, social: false, options: false, economy: false, rest: false,
      http: false
    })
    expect(card.description).toBe('a venue')
    expect(card.spec).toEqual({ x: 1 })
  })

  it('summarises only the CONNECTED venues, naming the capabilities each has', () => {
    connMock.cards = [
      { id: 'binance', name: 'Binance', connected: true, capabilities: { data: true, trading: true } },
      { id: 'kalshi', name: 'Kalshi', connected: false, capabilities: { data: true } },
      { id: 'clickhouse', name: 'ClickHouse', connected: true, capabilities: { query: true } }
    ]

    expect(toolDeps.connectionsSummary()).toBe(
      '- binance (Binance): data, trading\n- clickhouse (ClickHouse): query'
    )
  })

  it('summarises to an empty string when nothing is connected', () => {
    connMock.cards = [{ id: 'kalshi', name: 'Kalshi', connected: false, capabilities: { data: true } }]
    expect(toolDeps.connectionsSummary()).toBe('')
  })

  it('lists each connected venue once, however many accounts it holds', () => {
    connMock.connections.value = {
      a: { venueId: 'oanda' },
      b: { venueId: 'oanda' },
      c: { venueId: 'binance' }
    }
    expect(deps.connectedVenueIds()).toEqual(['oanda', 'binance'])
  })

  it('forwards the venue and account options to runtimeConnFor untouched', () => {
    deps.runtimeConnFor('oanda', { connectionId: 'c1', account: '101-004' })
    expect(connMock.runtimeCalls).toEqual([{ venueId: 'oanda', opts: { connectionId: 'c1', account: '101-004' } }])
  })

  it('hydrates connections before a run resolves venues', async () => {
    await toolDeps.ensureConnectionsLoaded()
    expect(connMock.ensureLoadedCalls).toBe(1)
  })

  it('hands the model the real registry, not a copy', () => {
    expect(deps.providers).toBe(PROVIDERS)
    expect(deps.defaultProviderFor).toBe(defaultProviderFor)
    expect(deps.getWidgetState).toBe(getWidgetState)
  })
})

describe('widget and screen inventory', () => {
  it('summarises the active screen\'s widgets, and nothing when it is empty', () => {
    expect(toolDeps.widgetsSummary()).toBe('')
    const a = addWidget('Chart')
    const b = addWidget('Table')
    expect(toolDeps.widgetsSummary()).toBe(`- ${a.id}: Chart\n- ${b.id}: Table`)
  })

  it('reports geometry for a free widget but omits it for a group member', () => {
    const free = addWidget('Chart')
    const member = addWidget('Tabbed')
    // Group members' fractions are group-relative, so they are meaningless to the model.
    member.groupId = 'g1'

    const listed = deps.listWidgets()
    const freeInfo = listed.find((w) => w.id === free.id)!
    const memberInfo = listed.find((w) => w.id === member.id)!

    expect(freeInfo.geom).toEqual({ fx: free.fx, fy: free.fy, fw: free.fw, fh: free.fh })
    expect(memberInfo.geom).toBeUndefined()
  })

  it('lists the screens with the active one flagged and its widget count', () => {
    addWidget()
    const other = dashboards.addDashboard()
    dashboards.setActive(screen.id)

    const listed = deps.listScreens()
    const mine = listed.find((s) => s.id === screen.id)!
    const theirs = listed.find((s) => s.id === other.id)!

    expect(mine.active).toBe(true)
    expect(mine.widgetCount).toBe(1)
    expect(theirs.active).toBe(false)
    expect(theirs.widgetCount).toBe(0)
  })

  it('creates a screen under the requested name, or the default one', () => {
    const named = deps.createScreen('Macro')
    expect(named.name).toBe('Macro')
    expect(dashboards.dashboards.value.find((d) => d.id === named.id)?.name).toBe('Macro')

    const unnamed = deps.createScreen()
    expect(unnamed.name).toBeTruthy()
    expect(dashboards.dashboards.value.some((d) => d.id === unnamed.id)).toBe(true)
  })

  it('switches by id, or by name however the model cased it', () => {
    const target = deps.createScreen('Macro Desk')
    dashboards.setActive(screen.id)

    expect(deps.switchScreen(target.id)).toEqual({ id: target.id, name: 'Macro Desk' })
    expect(dashboards.activeDashboard.value?.id).toBe(target.id)

    dashboards.setActive(screen.id)
    expect(deps.switchScreen('  macro desk  ').id).toBe(target.id)
    expect(dashboards.activeDashboard.value?.id).toBe(target.id)
  })

  it('refuses an unknown screen and names the ones that exist', () => {
    dashboards.renameDashboard(screen.id, 'Macro Desk')
    expect(() => deps.switchScreen('Nope')).toThrow(/No screen "Nope"/)
    expect(() => deps.switchScreen('Nope')).toThrow(/"Macro Desk"/)
  })
})

describe('layout tools', () => {
  it('arranges the ACTIVE screen only — ids from another screen move nothing', () => {
    const mine = addWidget()
    const otherScreen = dashboards.addDashboard()
    const otherId = dashboards.addWidget(otherScreen.id)!
    dashboards.setActive(screen.id)

    expect(deps.arrangeWidgets([{ id: otherId, fx: 0, fy: 0, fw: 0.5, fh: 0.5 }])).toBe(0)
    expect(deps.arrangeWidgets([{ id: mine.id, fx: 0, fy: 0, fw: 0.6, fh: 0.6 }])).toBe(1)
  })

  it('tidies the active screen, and reports when it left a hand-arranged one alone', () => {
    addWidget()
    addWidget()
    expect(deps.tidyLayout().skipped).toBe(false)

    screen.handArranged = true
    expect(deps.tidyLayout()).toEqual({ moved: 0, skipped: true })
  })
})

describe('createWidget', () => {
  it('propagates Stop into its widget build and ignores a late successful result',async()=>{
    let release!:()=>void
    chatMock.hold=new Promise<void>(resolve=>{release=resolve})
    const controller=new AbortController()
    const bound=toolDeps.buildDeps({signal:controller.signal})
    const pending=bound.createWidget('an alarm','Alarm')
    const rejected=expect(pending).rejects.toThrow()
    await vi.waitFor(()=>expect(chatMock.sends).toHaveLength(1))
    controller.abort()
    expect(chatMock.stops).toBe(1)
    release()
    await rejected
    expect(chatMock.stops).toBe(1)
  })
  it('hands the shell id back BEFORE the slow build, so the code can stream into it', async () => {
    const shells: { id: string, title: string }[] = []

    const res = await deps.createWidget('a btc chart', 'BTC', undefined, (shell) => {
      chatMock.order.push('shell')
      shells.push(shell)
    })

    expect(chatMock.order).toEqual(['shell', 'send', 'built'])
    expect(shells[0]!.id).toBe(res.id)
    // The shell is a REAL box on the canvas, not a placeholder id.
    expect(screen.widgets.some((w) => w.id === res.id)).toBe(true)
    // The build runs through a chat turn bound to that same id.
    expect(chatMock.ids).toEqual([res.id])
    expect(chatMock.sends).toEqual(['a btc chart'])
  })

  it('names the box up front when a title is given, and never asks for one', async () => {
    const res = await deps.createWidget('a btc chart', 'BTC Candles')

    expect(screen.widgets.find((w) => w.id === res.id)?.title).toBe('BTC Candles')
    expect(chatMock.titlePrompts).toEqual([])
    expect(useWidgetView().get(res.id)).toBe('ui')
  })

  it('auto-names the box from the prompt when no title is given', async () => {
    chatMock.title = 'BTC Candles'

    const res = await deps.createWidget('  a btc chart  ')

    expect(chatMock.titlePrompts).toEqual(['a btc chart'])
    expect(screen.widgets.find((w) => w.id === res.id)?.title).toBe('BTC Candles')
    expect(res.title).toBe('BTC Candles')
  })

  it('keeps building when auto-naming fails', async () => {
    chatMock.titleThrows = true

    const res = await deps.createWidget('a btc chart')

    expect(screen.widgets.some((w) => w.id === res.id)).toBe(true)
    expect(res.title).toBeTruthy()
  })

  it('builds each widget through its OWN chat turn, so parallel builds cannot race', async () => {
    const first = await deps.createWidget('a kpi', 'KPI', 'card')
    const second = await deps.createWidget('a board', 'Board', 'hero')

    expect(first.id).not.toBe(second.id)
    // One useWidgetChat instance per widget id — the id-isolation the source relies on.
    expect(chatMock.ids).toEqual([first.id, second.id])
    expect(screen.widgets.map((w) => w.id).sort()).toEqual([first.id, second.id].sort())
  })

  it('refuses an empty prompt without touching the canvas', async () => {
    await expect(deps.createWidget('   ')).rejects.toThrow('A widget prompt is required')
    expect(screen.widgets).toHaveLength(0)
  })

  it('reports that a locked screen would not take the widget', async () => {
    screen.locked = true
    await expect(deps.createWidget('a btc chart')).rejects.toThrow('Could not add a widget to the current dashboard')
  })

  // The incident this guards: `builtVersion: false` also means "the agent asked a
  // question". Removing the shell there deletes the live conversation.
  it('keeps the widget alive when the agent asked a question instead of building', async () => {
    chatMock.built = false
    chatMock.error.value = null
    chatMock.messages.value = [
      { role: 'user', content: 'a chart' },
      { role: 'assistant', content: '  Which venue should it read? ', options: ['binance', 'oanda'] }
    ]

    const res = await deps.createWidget('a chart')

    expect(res.question).toBe('Which venue should it read?')
    // The answers ride up so the timeline can offer buttons instead of a retype.
    expect(res.options).toEqual(['binance', 'oanda'])
    expect(screen.widgets.some((w) => w.id === res.id)).toBe(true)
    // The prompt view is what shows that conversation.
    expect(useWidgetView().get(res.id)).toBe('prompt')
  })

  it('tears the shell down only when nothing at all was persisted', async () => {
    chatMock.built = false
    chatMock.messages.value = []
    chatMock.error.value = ' generation exploded '

    await expect(deps.createWidget('a chart')).rejects.toThrow('Widget generation failed: generation exploded')
    expect(screen.widgets).toHaveLength(0)
  })

  it('does not mistake a FAILED assistant turn for a question', async () => {
    chatMock.built = false
    chatMock.error.value = null
    // An errored, empty assistant bubble is a failure, not a conversation.
    chatMock.messages.value = [{ role: 'assistant', content: '   ', error: true }]

    await expect(deps.createWidget('a chart')).rejects.toThrow('Widget generation did not produce code')
    expect(screen.widgets).toHaveLength(0)
  })

  it('treats a null send result as a failure too', async () => {
    chatMock.sendReturnsNull = true
    chatMock.error.value = null

    await expect(deps.createWidget('a chart')).rejects.toThrow('Widget generation did not produce code')
    expect(screen.widgets).toHaveLength(0)
  })
})

describe('refineWidget', () => {
  it('rewrites a widget in place and returns to the running view', async () => {
    const w = addWidget('Chart')

    const res = await deps.refineWidget(w.id, '  switch it to binance  ')

    expect(res).toEqual({ id: w.id, title: 'Chart' })
    expect(chatMock.ids).toEqual([w.id])
    expect(chatMock.sends).toEqual(['switch it to binance'])
    expect(useWidgetView().get(w.id)).toBe('ui')
  })

  it('finds a widget on any screen, not just the active one', async () => {
    const otherScreen = dashboards.addDashboard()
    const otherId = dashboards.addWidget(otherScreen.id)!
    dashboards.setActive(screen.id)

    const res = await deps.refineWidget(otherId, 'make it live')
    expect(res.id).toBe(otherId)
  })

  it('refuses an empty prompt and an unknown id, pointing at list_widgets', async () => {
    const w = addWidget()
    await expect(deps.refineWidget(w.id, '  ')).rejects.toThrow('A refine prompt is required')
    await expect(deps.refineWidget('nope', 'do it')).rejects.toThrow('No widget with id nope — check the ids with list_widgets.')
    expect(chatMock.sends).toEqual([])
  })

  it('relays the generator\'s reason on a failed refine, leaving the view untouched', async () => {
    const w = addWidget()
    useWidgetView().set(w.id, 'prompt')
    chatMock.built = false
    chatMock.error.value = 'rate limited'

    await expect(deps.refineWidget(w.id, 'make it live')).rejects.toThrow('Widget refine failed: rate limited')
    // The switch to the running view only happens on a successful rewrite.
    expect(useWidgetView().get(w.id)).toBe('prompt')
  })

  it('falls back to a generic message when the refine reported no reason', async () => {
    const w = addWidget()
    chatMock.built = false
    chatMock.error.value = null

    await expect(deps.refineWidget(w.id, 'make it live')).rejects.toThrow('Widget refine did not produce code')
  })
})

describe('link tools', () => {
  it('lists links with their code status, loading the store first', async () => {
    linksMock.links.value = [
      {
        id: 'l1', title: 'Symbol relay', sourceWidgetId: 'a', targetWidgetId: 'b',
        bidirectional: true, enabled: true, createdAt: 0, updatedAt: 0,
        versions: [{ id: 'v1', code: 'export function connect(){}' }],
        activeVersionId: 'v1'
      },
      {
        id: 'l2', title: 'Empty', sourceWidgetId: 'a', targetWidgetId: 'b',
        bidirectional: false, enabled: false, createdAt: 0, updatedAt: 0,
        versions: [], activeVersionId: null
      }
    ] as unknown as Link[]

    const listed = await deps.listLinks()

    expect(linksMock.loadCalls).toBe(1)
    expect(listed).toEqual([
      { id: 'l1', title: 'Symbol relay', sourceWidgetId: 'a', targetWidgetId: 'b', bidirectional: true, enabled: true, hasCode: true },
      { id: 'l2', title: 'Empty', sourceWidgetId: 'a', targetWidgetId: 'b', bidirectional: false, enabled: false, hasCode: false }
    ])
  })

  it('creates the link and generates its routing code', async () => {
    const a = addWidget('Watchlist')
    const b = addWidget('Chart')

    const res = await deps.linkWidgets(a.id, b.id, { prompt: 'row click sets the symbol', bidirectional: true, title: 'Relay' })

    expect(linksMock.createArgs).toEqual([
      { sourceWidgetId: a.id, targetWidgetId: b.id, bidirectional: true, title: 'Relay' }
    ])
    expect(linksMock.generateArgs).toEqual([{ id: res.id, prompt: 'row click sets the symbol' }])
    // A title was supplied, so no auto-naming round trip.
    expect(linksMock.titlePrompts).toEqual([])
    expect(res.title).toBe('Relay')
    // What the step card needs to say it in the user's language.
    expect(res).toMatchObject({ sourceTitle: 'Watchlist', targetTitle: 'Chart', bidirectional: true, updated: false })
  })

  it('auto-names an untitled link from its prompt', async () => {
    const a = addWidget()
    const b = addWidget()
    linksMock.autoTitle = 'Symbol relay'

    const res = await deps.linkWidgets(a.id, b.id, { prompt: 'row click sets the symbol' })

    expect(linksMock.titlePrompts).toEqual(['row click sets the symbol'])
    expect(linksMock.renames).toEqual([{ id: res.id, title: 'Symbol relay' }])
    expect(res.title).toBe('Symbol relay')
  })

  it('keeps the created name when auto-naming yields nothing', async () => {
    const a = addWidget()
    const b = addWidget()
    linksMock.autoTitleThrows = true

    const res = await deps.linkWidgets(a.id, b.id, { prompt: 'wire them' })

    expect(linksMock.renames).toEqual([])
    expect(res.title).toBe('Untitled link')
  })

  it('validates both endpoints across every screen before creating anything', async () => {
    const a = addWidget()
    const otherScreen = dashboards.addDashboard()
    const crossScreen = dashboards.addWidget(otherScreen.id)!
    dashboards.setActive(screen.id)

    // A widget on another screen is a legitimate endpoint…
    await deps.linkWidgets(a.id, crossScreen, { prompt: 'wire them' })
    expect(linksMock.createArgs).toHaveLength(1)

    // …an id that exists nowhere is not.
    await expect(deps.linkWidgets(a.id, 'ghost', { prompt: 'wire them' }))
      .rejects.toThrow('No widget with id ghost — check the ids with list_widgets.')
    expect(linksMock.createArgs).toHaveLength(1)
  })

  it('rolls the link back when generation produced no code', async () => {
    const a = addWidget()
    const b = addWidget()
    linksMock.saves = false
    linksMock.error.value = '  model refused  '

    await expect(deps.linkWidgets(a.id, b.id, { prompt: 'wire them' }))
      .rejects.toThrow('Link generation failed: model refused')

    // A link with no code routes nothing — it must not survive the failure.
    expect(linksMock.removed).toEqual(['link-1'])
    expect(linksMock.links.value).toHaveLength(0)
  })

  it('rolls back with a generic message when no reason was recorded', async () => {
    const a = addWidget()
    const b = addWidget()
    linksMock.saves = false
    linksMock.error.value = null

    await expect(deps.linkWidgets(a.id, b.id, { prompt: 'wire them' }))
      .rejects.toThrow('Link generation did not produce code')
    expect(linksMock.removed).toHaveLength(1)
  })

  // create() upserts on the pair: re-wiring two widgets that already have a wire hands
  // back THAT wire, code and history included. A failed re-generation is an edit that
  // never landed — it must not cost the user the wire they had.
  it('keeps a pre-existing wire when re-generating it fails', async () => {
    const a = addWidget()
    const b = addWidget()
    await deps.linkWidgets(a.id, b.id, { prompt: 'wire them', title: 'Mine' })
    linksMock.saves = false

    await expect(deps.linkWidgets(b.id, a.id, { prompt: 'now also the timeframe' })).rejects.toThrow()
    expect(linksMock.removed).toEqual([])
    expect(linksMock.links.value).toHaveLength(1)
  })

  it('does not auto-rename a pre-existing wire', async () => {
    const a = addWidget()
    const b = addWidget()
    await deps.linkWidgets(a.id, b.id, { prompt: 'wire them', title: 'Mine' })
    linksMock.autoTitle = 'Something else'

    const res = await deps.linkWidgets(a.id, b.id, { prompt: 'now also the timeframe' })
    expect(linksMock.titlePrompts).toEqual([])
    expect(linksMock.renames).toEqual([])
    expect(res.title).toBe('Mine')
    expect(res.updated).toBe(true)
  })
})

describe('order confirmation', () => {
  it('routes a trade through the host gate and resolves with the user\'s answer', async () => {
    const pending = deps.requestOrderConfirm({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', side: 'buy', units: 1000 })

    const gate = useOrderConfirm()
    // The queue now carries a union of request kinds — narrow to the broker one.
    const head = gate.current.value
    expect(head && 'symbol' in head ? head.symbol : null).toBe('EUR_USD')
    expect(head && 'venue' in head ? head.venue : null).toBe('oanda')

    gate.resolveCurrent(false)
    await expect(pending).resolves.toBe(false)
  })
})

describe('createWidget placement and background builds', () => {
  it('builds on the screen it was told to, even when another screen is active', async () => {
    const target = screen
    const other = dashboards.addDashboard()
    expect(dashboards.activeId.value).toBe(other.id)

    const res = await deps.createWidget('a chart', 'C', undefined, undefined, { screenId: target.id })

    expect(target.widgets.some((w) => w.id === res.id)).toBe(true)
    expect(other.widgets.some((w) => w.id === res.id)).toBe(false)
  })

  it('refuses a screen that no longer exists', async () => {
    await expect(deps.createWidget('a chart', 'C', undefined, undefined, { screenId: 'gone' })).rejects.toThrow(/no longer exists/)
  })

  it('returns as soon as the build has STARTED when asked to run in the background', async () => {
    let release!: () => void
    chatMock.hold = new Promise<void>((r) => { release = r })

    const res = await deps.createWidget('a slow chart', 'Slow', undefined, undefined, { background: true })

    // Started, not finished.
    expect(chatMock.sends).toEqual(['a slow chart'])
    expect(chatMock.order).toEqual(['send'])
    expect(res.title).toBe('Slow')
    expect(screen.widgets.some((w) => w.id === res.id)).toBe(true)

    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(chatMock.order).toEqual(['send', 'built'])
    expect(useWidgetView().get(res.id)).toBe('ui')
  })

  it('never fails the turn when a background build fails', async () => {
    chatMock.built = false
    chatMock.error.value = 'boom'
    const res = await deps.createWidget('bad', 'Bad', undefined, undefined, { background: true })
    await new Promise((r) => setTimeout(r, 0))
    // The shell stays: the failure lives in the widget's own chat.
    expect(screen.widgets.some((w) => w.id === res.id)).toBe(true)
  })
})

describe('copilot-only deps', () => {
  it('adds the app group only when asked', () => {
    expect(deps.app).toBeUndefined()
    expect(toolDeps.buildDeps({ app: true }).app).toBeDefined()
  })

  it('stamps Copilot trades as voice-answerable and withdraws them on abort', async () => {
    const ac = new AbortController()
    const withSignal = toolDeps.buildDeps({ signal: ac.signal })
    const pending = withSignal.requestOrderConfirm({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', side: 'buy', units: 10 })
    const gate = useOrderConfirm()
    expect(gate.current.value?.origin).toBe('copilot')
    expect(gate.current.value?.voiceConfirmable).toBe(true)
    ac.abort()
    await expect(pending).resolves.toBe(false)
    expect(gate.current.value).toBeNull()
  })
})
