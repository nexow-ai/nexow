// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { makeCopilotExecutor, copilotClientTools, type CopilotToolDeps } from '~/copilot/copilotTools'

// Build a fake app-deps surface for the executor. Providers only need the methods a
// given test exercises; resolveCapable checks `provider[capability]` truthiness, so a
// present method both declares the capability and does the work.
function makeDeps(over: Partial<CopilotToolDeps> = {}) {
  const query = vi.fn(async (..._args: any[]) => ({ columns: ['n'], rowCount: 1, rows: [{ n: 42 }] }))
  const fetchHistory = vi.fn(async () => [{ time: 1, open: 1, high: 2, low: 0.5, close: 1.5 }, { time: 2, open: 1.5, high: 2, low: 1, close: 1.8 }])
  const placeOrder = vi.fn(async (..._args: any[]) => ({ status: 'FILLED', units: 100, instrument: 'EUR_USD', price: 1.1 }))
  const closePosition = vi.fn(async (..._args: any[]) => ({ status: 'CLOSED', units: 100, instrument: 'EUR_USD' }))

  const providers = {
    clickhouse: { id: 'clickhouse', name: 'ClickHouse', query },
    binance: { id: 'binance', name: 'Binance', fetchHistory },
    oanda: { id: 'oanda', name: 'OANDA', placeOrder, closePosition }
  } as unknown as CopilotToolDeps['providers']

  const deps: CopilotToolDeps = {
    providerInfo: () => [
      { id: 'clickhouse', name: 'ClickHouse', connected: true, capabilities: { data: false, account: false, trading: false, query: true, vector: false, social: false, options: false, economy: false, rest: false } },
      { id: 'oanda', name: 'OANDA', connected: true, capabilities: { data: true, account: true, trading: true, query: false, vector: false, social: false, options: false, economy: false, rest: false } },
      { id: 'qdrant', name: 'Qdrant', connected: false, capabilities: { data: false, account: false, trading: false, query: false, vector: true, social: false, options: false, economy: false, rest: false } }
    ],
    runtimeConnFor: () => ({ id: 'conn', venueId: 'x' }) as unknown as ReturnType<CopilotToolDeps['runtimeConnFor']>,
    providers,
    connectedVenueIds: () => ['clickhouse', 'oanda'],
    defaultProviderFor: () => 'binance',
    listWidgets: () => [{ id: 'w1', title: 'BTC chart', geom: { fx: 0.01, fy: 0.02, fw: 0.6, fh: 0.54 } }],
    getWidgetState: async () => ({ symbol: 'BTCUSDT' }),
    createWidget: async (_p, title) => ({ id: 'w2', title: title ?? 'New widget' }),
    refineWidget: vi.fn(async (widgetId: string) => ({ id: widgetId, title: 'BTC chart' })),
    arrangeWidgets: vi.fn(() => 1),
    tidyLayout: vi.fn(() => ({ moved: 3, skipped: false })),
    listLinks: vi.fn(async () => [
      { id: 'l1', title: 'Watchlist → chart', sourceWidgetId: 'w1', targetWidgetId: 'w2', bidirectional: false, enabled: true, hasCode: true }
    ]),
    linkWidgets: vi.fn(async (_s: string, _t: string, opts: { title?: string, bidirectional?: boolean }) => ({
      id: 'l2',
      title: opts.title ?? 'New link',
      sourceTitle: 'Watchlist',
      targetTitle: 'Chart',
      bidirectional: !!opts.bidirectional,
      updated: false
    })),
    listScreens: () => [
      { id: 's1', name: 'Screen 1', active: true, widgetCount: 2 },
      { id: 's2', name: 'Founder HQ', active: false, widgetCount: 0 }
    ],
    createScreen: vi.fn((name?: string) => ({ id: 's3', name: name ?? 'Screen 3' })),
    switchScreen: vi.fn(() => ({ id: 's2', name: 'Founder HQ' })),
    requestOrderConfirm: vi.fn(async () => false),
    ...over
  }
  return { deps, query, fetchHistory, placeOrder, closePosition }
}

describe('copilotClientTools', () => {
  it('omits trading tools by default and includes them under the trading scope', () => {
    const read = copilotClientTools().map((t) => t.name)
    expect(read).toContain('query_database')
    expect(read).not.toContain('place_order')
    expect(read).not.toContain('close_position')

    const full = copilotClientTools({ trading: true }).map((t) => t.name)
    expect(full).toContain('place_order')
    expect(full).toContain('close_position')
  })

  it('can disable connector and widget groups independently', () => {
    const widgetsOnly = copilotClientTools({ connectors: false, widgets: true }).map((t) => t.name)
    expect(widgetsOnly).toContain('list_widgets')
    expect(widgetsOnly).not.toContain('query_database')

    const connectorsOnly = copilotClientTools({ connectors: true, widgets: false }).map((t) => t.name)
    expect(connectorsOnly).toContain('query_database')
    expect(connectorsOnly).not.toContain('create_widget')
    expect(connectorsOnly).not.toContain('arrange_widgets')
    expect(connectorsOnly).not.toContain('create_screen')
  })

  it('ships the layout, link and screen tools in the widgets group', () => {
    const names = copilotClientTools({ connectors: false, widgets: true }).map((t) => t.name)
    for (const n of ['arrange_widgets', 'link_widgets', 'list_links', 'list_screens', 'create_screen', 'switch_screen']) {
      expect(names).toContain(n)
    }
  })
})

describe('makeCopilotExecutor dispatch', () => {
  it('list_connections returns only the connected venues', async () => {
    const { deps } = makeDeps()
    const exec = makeCopilotExecutor(deps)
    const res = await exec('list_connections', {}, 'u1')
    expect(res.isError).toBeFalsy()
    expect(res.content).toContain('clickhouse')
    expect(res.content).toContain('oanda')
    expect(res.content).not.toContain('qdrant') // not connected
  })

  it('query_database runs the read-only query on the resolved SQL venue', async () => {
    const { deps, query } = makeDeps()
    const exec = makeCopilotExecutor(deps)
    const res = await exec('query_database', { sql: 'SELECT count() FROM t' }, 'u1')
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]![0]).toMatchObject({ sql: 'SELECT count() FROM t', provider: 'clickhouse' })
    expect(res.content).toContain('1 row')
  })

  it('market_history picks the venue by symbol shape when none is given', async () => {
    const { deps, fetchHistory } = makeDeps()
    const exec = makeCopilotExecutor(deps)
    const res = await exec('market_history', { symbol: 'BTCUSDT' }, 'u1')
    expect(fetchHistory).toHaveBeenCalledTimes(1)
    expect(res.content).toContain('BTCUSDT')
    expect((res.meta as { venueId: string }).venueId).toBe('binance')
  })

  it('list_widgets / read_widget read the dashboard', async () => {
    const { deps } = makeDeps()
    const exec = makeCopilotExecutor(deps)
    expect((await exec('list_widgets', {}, 'u1')).content).toContain('BTC chart')
    expect((await exec('read_widget', { widgetId: 'w1' }, 'u1')).content).toContain('BTCUSDT')
  })

  it('create_widget delegates to the generation dep', async () => {
    const createWidget = vi.fn(async (..._args: any[]) => ({ id: 'w9', title: 'BTC vs ETH' }))
    const { deps } = makeDeps({ createWidget })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('create_widget', { prompt: '  chart BTC vs ETH  ', title: '  BTC board  ' }, 'u1')
    expect(createWidget).toHaveBeenCalledWith('chart BTC vs ETH', 'BTC board', undefined, expect.any(Function))
    expect(res.content).toContain('BTC vs ETH')
  })

  it('create_widget binds the build to its step as soon as the shell exists', async () => {
    // The shell callback fires long before the build resolves — that is what lets
    // the timeline show the code streaming instead of a spinner then a JSON blob.
    const createWidget = vi.fn(async (_p: string, _t?: string, _s?: string, onShell?: (s: { id: string, title: string }) => void) => {
      onShell?.({ id: 'w9', title: 'BTC vs ETH' })
      return { id: 'w9', title: 'BTC vs ETH' }
    })
    const onProgress = vi.fn()
    const { deps } = makeDeps({ createWidget: createWidget as unknown as CopilotToolDeps['createWidget'] })
    const exec = makeCopilotExecutor(deps, { onProgress })
    await exec('create_widget', { prompt: 'chart BTC vs ETH' }, 'use-42')
    expect(onProgress).toHaveBeenCalledWith('use-42', {
      build: { widgetId: 'w9', mode: 'create', title: 'BTC vs ETH' }
    })
  })

  it('create_widget composes the screen gaplessly after a build', async () => {
    const tidyLayout = vi.fn(() => ({ moved: 4, skipped: false }))
    const { deps } = makeDeps({ tidyLayout })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('create_widget', { prompt: 'a kanban board' }, 'u1')
    expect(tidyLayout).toHaveBeenCalledTimes(1)
    expect(res.content).toContain('no gaps')
  })

  it('create_widget tells the model when it left a hand-arranged screen alone', async () => {
    // Silence here is the failure mode: the user sees their new widget land in a
    // gap and no explanation of why the screen wasn't recomposed.
    const tidyLayout = vi.fn(() => ({ moved: 0, skipped: true }))
    const { deps } = makeDeps({ tidyLayout })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('create_widget', { prompt: 'a kanban board' }, 'u1')
    expect(res.content).toContain('left exactly as the user arranged it')
    expect(res.content).toContain('offer to re-compose')
    expect((res.meta as { layout: unknown }).layout).toEqual({ moved: 0, skipped: true })
  })

  it('create_widget surfaces the widget agent’s answers as clickable options', async () => {
    const onProgress = vi.fn()
    const { deps } = makeDeps({
      createWidget: async () => ({
        id: 'w9',
        title: 'Kanban',
        question: 'Which columns should it start with?',
        options: ['To do / Doing / Done', 'Backlog / This week / Shipped', '  ']
      })
    })
    const exec = makeCopilotExecutor(deps, { onProgress })
    const res = await exec('create_widget', { prompt: 'a kanban board' }, 'use-9')
    // Blank options are dropped; the rest reach the UI.
    expect(onProgress).toHaveBeenCalledWith('use-9', {
      ask: {
        question: 'Which columns should it start with?',
        options: ['To do / Doing / Done', 'Backlog / This week / Shipped']
      }
    })
    // …and the model is told they are already on screen, so it doesn't repeat them.
    expect(res.content).toContain('do NOT list the options again')
  })

  it('create_widget relays a question with no options without an ask patch', async () => {
    const onProgress = vi.fn()
    const { deps } = makeDeps({
      createWidget: async () => ({ id: 'w9', title: 'Kanban', question: 'What should it track?' })
    })
    const exec = makeCopilotExecutor(deps, { onProgress })
    const res = await exec('create_widget', { prompt: 'a board' }, 'u1')
    expect(onProgress).not.toHaveBeenCalledWith('u1', expect.objectContaining({ ask: expect.anything() }))
    expect(res.content).toContain('What should it track?')
  })

  it('create_widget still succeeds when the layout pass throws', async () => {
    // Composition is a finish, not a precondition: a widget the user can see must
    // never be reported as a failed build because tidying it up went wrong.
    const tidyLayout = vi.fn(() => {
      throw new Error('canvas not measured')
    })
    const { deps } = makeDeps({ tidyLayout })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('create_widget', { prompt: 'a kanban board' }, 'u1')
    expect(res.isError).toBeFalsy()
    expect(res.content).toContain('Created the widget')
  })

  it('create_widget skips the layout pass when the agent asked a question instead', async () => {
    const tidyLayout = vi.fn(() => ({ moved: 2, skipped: false }))
    const { deps } = makeDeps({
      tidyLayout,
      createWidget: async () => ({ id: 'w9', title: 'Kanban', question: 'Which columns?' })
    })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('create_widget', { prompt: 'a kanban board' }, 'u1')
    expect(tidyLayout).not.toHaveBeenCalled()
    expect(res.content).toContain('Which columns?')
  })

  it('refine_widget binds its step to the widget being rewritten', async () => {
    const onProgress = vi.fn()
    const { deps } = makeDeps()
    const exec = makeCopilotExecutor(deps, { onProgress })
    await exec('refine_widget', { widgetId: 'w1', prompt: 'add an EMA 200' }, 'use-7')
    expect(onProgress).toHaveBeenCalledWith('use-7', { build: { widgetId: 'w1', mode: 'refine' } })
  })

  it('create_widget rejects an empty prompt before adding anything', async () => {
    const createWidget = vi.fn(async (..._args: any[]) => ({ id: 'w9', title: 'Should not happen' }))
    const { deps } = makeDeps({ createWidget })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('create_widget', { prompt: '   ' }, 'u1')
    expect(createWidget).not.toHaveBeenCalled()
    expect(res.isError).toBe(true)
    expect(res.content).toContain('requires a prompt')
  })

  it('create_widget forwards a valid size preset and drops an unknown one', async () => {
    const createWidget = vi.fn(async (..._args: any[]) => ({ id: 'w9', title: 'Kanban' }))
    const { deps } = makeDeps({ createWidget })
    const exec = makeCopilotExecutor(deps)
    await exec('create_widget', { prompt: 'a kanban board', size: 'hero' }, 'u1')
    expect(createWidget).toHaveBeenCalledWith('a kanban board', undefined, 'hero', expect.any(Function))
    await exec('create_widget', { prompt: 'a kanban board', size: 'gigantic' }, 'u2')
    expect(createWidget).toHaveBeenLastCalledWith('a kanban board', undefined, undefined, expect.any(Function))
  })

  it('list_widgets renders geometry as canvas percentages', async () => {
    const exec = makeCopilotExecutor(makeDeps().deps)
    const res = await exec('list_widgets', {}, 'u1')
    expect(res.content).toContain('at 1%,2% size 60%×54%')
  })

  it('arrange_widgets normalizes percent coordinates and delegates', async () => {
    const arrangeWidgets = vi.fn(() => 2)
    const { deps } = makeDeps({ arrangeWidgets })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('arrange_widgets', {
      layout: [
        { widgetId: 'w1', x: 0.01, y: 0.02, w: 0.6, h: 0.6 },
        { widgetId: 'w2', x: 62, y: 2, w: 36, h: 60 } // percent form
      ]
    }, 'u1')
    expect(arrangeWidgets).toHaveBeenCalledWith([
      { id: 'w1', fx: 0.01, fy: 0.02, fw: 0.6, fh: 0.6 },
      { id: 'w2', fx: 0.62, fy: 0.02, fw: 0.36, fh: 0.6 }
    ])
    expect(res.content).toContain('Arranged 2')
  })

  it('arrange_widgets errors on an empty or unmatched layout', async () => {
    const { deps } = makeDeps({ arrangeWidgets: vi.fn(() => 0) })
    const exec = makeCopilotExecutor(deps)
    expect((await exec('arrange_widgets', { layout: [] }, 'u1')).isError).toBe(true)
    const unmatched = await exec('arrange_widgets', { layout: [{ widgetId: 'nope', x: 0, y: 0, w: 0.5, h: 0.5 }] }, 'u2')
    expect(unmatched.isError).toBe(true)
    expect(unmatched.content).toContain('list_widgets')
  })

  it('refine_widget delegates and validates its inputs', async () => {
    const { deps } = makeDeps()
    const exec = makeCopilotExecutor(deps)
    const res = await exec('refine_widget', { widgetId: 'w1', prompt: ' emit the symbol on row click ' }, 'u1')
    expect(deps.refineWidget).toHaveBeenCalledWith('w1', 'emit the symbol on row click')
    expect(res.content).toContain('new version is live')
    expect((await exec('refine_widget', { widgetId: 'w1' }, 'u2')).isError).toBe(true)
    expect((await exec('refine_widget', { prompt: 'x' }, 'u3')).isError).toBe(true)
  })

  it('link_widgets validates endpoints and defaults the behavior prompt', async () => {
    const { deps } = makeDeps()
    const exec = makeCopilotExecutor(deps)
    const res = await exec('link_widgets', { sourceWidgetId: 'w1', targetWidgetId: 'w2' }, 'u1')
    expect(deps.linkWidgets).toHaveBeenCalledWith('w1', 'w2', {
      prompt: "Mirror the standard topics: forward 'symbol' and 'timeframe' events from the source widget to the target widget.",
      bidirectional: false,
      title: undefined
    })
    expect(res.content).toContain('is live')
    expect((await exec('link_widgets', { sourceWidgetId: 'w1', targetWidgetId: 'w1' }, 'u2')).isError).toBe(true)
    expect((await exec('link_widgets', { sourceWidgetId: 'w1' }, 'u3')).isError).toBe(true)
  })

  it('link_widgets forwards a custom behavior and direction', async () => {
    const { deps } = makeDeps()
    const exec = makeCopilotExecutor(deps)
    await exec('link_widgets', {
      sourceWidgetId: 'w1',
      targetWidgetId: 'w2',
      behavior: 'clicking a row sets the chart symbol',
      bidirectional: true,
      title: ' Sync '
    }, 'u1')
    expect(deps.linkWidgets).toHaveBeenCalledWith('w1', 'w2', {
      prompt: 'clicking a row sets the chart symbol',
      bidirectional: true,
      title: 'Sync'
    })
  })

  it('list_links flags a code-less link as routing nothing', async () => {
    const listLinks = vi.fn(async () => [
      { id: 'l1', title: 'Dead link', sourceWidgetId: 'a', targetWidgetId: 'b', bidirectional: true, enabled: true, hasCode: false }
    ])
    const { deps } = makeDeps({ listLinks })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('list_links', {}, 'u1')
    expect(res.content).toContain('<->')
    expect(res.content).toContain('NO CODE')
  })

  it('screen tools list, create and switch screens', async () => {
    const { deps } = makeDeps()
    const exec = makeCopilotExecutor(deps)
    const list = await exec('list_screens', {}, 'u1')
    expect(list.content).toContain('Screen 1')
    expect(list.content).toContain('ACTIVE')
    const created = await exec('create_screen', { name: '  Trading  ' }, 'u2')
    expect(deps.createScreen).toHaveBeenCalledWith('Trading')
    expect(created.content).toContain('switched to it')
    const switched = await exec('switch_screen', { screen: 'Founder HQ' }, 'u3')
    expect(deps.switchScreen).toHaveBeenCalledWith('Founder HQ')
    expect(switched.content).toContain('Founder HQ')
    expect((await exec('switch_screen', { screen: '  ' }, 'u4')).isError).toBe(true)
  })
})

describe('makeCopilotExecutor trade gating', () => {
  it('does NOT place an order when the confirmation dialog is declined', async () => {
    const requestOrderConfirm = vi.fn(async () => false)
    const { deps, placeOrder } = makeDeps({ requestOrderConfirm })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('place_order', { venueId: 'oanda', symbol: 'EUR_USD', side: 'buy', units: 1000 }, 'u1')
    expect(requestOrderConfirm).toHaveBeenCalledTimes(1)
    expect(placeOrder).not.toHaveBeenCalled() // gated
    expect(res.content).toMatch(/declined/i)
    expect((res.meta as { declined?: boolean }).declined).toBe(true)
  })

  it('places the order only after the dialog approves, with signed units for a sell', async () => {
    const requestOrderConfirm = vi.fn(async () => true)
    const { deps, placeOrder } = makeDeps({ requestOrderConfirm })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('place_order', { venueId: 'oanda', symbol: 'EUR_USD', side: 'sell', units: 1000 }, 'u1')
    expect(requestOrderConfirm).toHaveBeenCalledTimes(1)
    expect(placeOrder).toHaveBeenCalledTimes(1)
    expect(placeOrder.mock.calls[0]![0]).toMatchObject({ symbol: 'EUR_USD', units: -1000 }) // sell → negative
    expect(res.content).toContain('FILLED')
  })

  it('does NOT close a position when the confirmation dialog is declined', async () => {
    const requestOrderConfirm = vi.fn(async () => false)
    const { deps, closePosition } = makeDeps({ requestOrderConfirm })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('close_position', { venueId: 'oanda', symbol: 'EUR_USD' }, 'u1')
    expect(requestOrderConfirm).toHaveBeenCalledTimes(1)
    expect(closePosition).not.toHaveBeenCalled()
    expect(res.content).toMatch(/declined/i)
  })
})

describe('makeCopilotExecutor missing-connection', () => {
  it('returns a friendly error telling the user to connect a venue', async () => {
    const { deps } = makeDeps({ connectedVenueIds: () => [] })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('query_database', { sql: 'SELECT 1' }, 'u1')
    expect(res.isError).toBe(true)
    expect(res.content).toMatch(/connect/i)
  })
})

describe('makeCopilotExecutor Google calendar/mail gating', () => {
  function google(confirm: (req: any) => Promise<boolean>, withApp = true) {
    const calendarEvents = vi.fn(async (..._a: any[]) => [{ id: 'e1', title: 'Standup', start: '2026-11-17T09:00:00+01:00', end: '2026-11-17T09:15:00+01:00', allDay: false }])
    const calendarCreate = vi.fn(async (..._a: any[]) => ({ id: 'e2', title: 'Lunch' }))
    const calendarDelete = vi.fn(async (..._a: any[]) => undefined)
    const mailThreads = vi.fn(async (..._a: any[]) => ({ threads: [{ id: 'a1', subject: 'Hola' }], nextPageToken: null }))
    const mailThread = vi.fn(async (..._a: any[]) => [{ id: 'm1', direction: 'inbound', fromEmail: 'luis@x.es', subject: 'Hola', text: 'hi' }])
    const mailReply = vi.fn(async (..._a: any[]) => ({ to: 'luis@x.es' }))
    const providers = {
      google_calendar: { id: 'google_calendar', name: 'Google Calendar', calendarEvents, calendarCreate, calendarDelete },
      gmail: { id: 'gmail', name: 'Gmail', mailThreads, mailThread, mailReply }
    } as unknown as CopilotToolDeps['providers']
    const { deps } = makeDeps({
      providers,
      connectedVenueIds: () => ['google_calendar', 'gmail'],
      app: withApp ? ({ confirm } as unknown as CopilotToolDeps['app']) : undefined
    })
    return { exec: makeCopilotExecutor(deps), calendarEvents, calendarCreate, calendarDelete, mailThread, mailReply, confirm }
  }

  it('reads need no confirmation', async () => {
    const confirm = vi.fn(async (..._r: any[]) => true)
    const { exec, calendarEvents } = google(confirm)
    const res = await exec('calendar', { action: 'list', days: 3 }, 'u1')
    expect(calendarEvents).toHaveBeenCalledTimes(1)
    expect(res.content).toContain('Standup')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('does NOT create an event when the dialog is declined', async () => {
    const confirm = vi.fn(async (..._r: any[]) => false)
    const { exec, calendarCreate } = google(confirm)
    const res = await exec('calendar', { action: 'create', title: 'Lunch', allDay: false, start: '2026-11-17T13:00:00+01:00', end: '2026-11-17T14:00:00+01:00' }, 'u1')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(calendarCreate).not.toHaveBeenCalled()
    expect((res.meta as { declined?: boolean }).declined).toBe(true)
  })

  it('creates only after approval; delete is flagged dangerous', async () => {
    const confirm = vi.fn(async (..._r: any[]) => true)
    const { exec, calendarCreate, calendarDelete } = google(confirm)
    await exec('calendar', { action: 'create', title: 'Lunch', allDay: false, start: '2026-11-17T13:00:00+01:00', end: '2026-11-17T14:00:00+01:00' }, 'u1')
    expect(calendarCreate).toHaveBeenCalledTimes(1)
    await exec('calendar', { action: 'delete', id: 'e1' }, 'u2')
    expect(confirm.mock.calls[1]![0]).toMatchObject({ action: 'calendarDelete', danger: true })
    expect(calendarDelete).toHaveBeenCalledTimes(1)
  })

  it('does NOT send a reply when declined, and shows the recipient + text when asking', async () => {
    const confirm = vi.fn(async (..._r: any[]) => false)
    const { exec, mailReply } = google(confirm)
    const res = await exec('mail', { action: 'reply', id: 'a1', text: 'Thanks!' }, 'u1')
    expect(mailReply).not.toHaveBeenCalled()
    expect(confirm.mock.calls[0]![0]).toMatchObject({ action: 'mailReply', args: { to: 'luis@x.es' } })
    expect(confirm.mock.calls[0]![0].detail).toContain('Thanks!')
    expect(res.content).toMatch(/declined/i)
  })

  it('sends the reply only after approval', async () => {
    const { exec, mailReply } = google(vi.fn(async (..._r: any[]) => true))
    const res = await exec('mail', { action: 'reply', id: 'a1', text: 'Thanks!' }, 'u1')
    expect(mailReply).toHaveBeenCalledTimes(1)
    expect(mailReply.mock.calls[0]![0]).toMatchObject({ id: 'a1', text: 'Thanks!' })
    expect(res.content).toContain('luis@x.es')
  })

  it('refuses writes where the live app (confirm dialog) is not available', async () => {
    const { exec, mailReply, calendarCreate } = google(vi.fn(async (..._r: any[]) => true), false)
    expect((await exec('mail', { action: 'reply', id: 'a1', text: 'x' }, 'u1')).isError).toBe(true)
    expect((await exec('calendar', { action: 'create', title: 'x', allDay: true, start: '2026-11-17', end: '2026-11-18' }, 'u2')).isError).toBe(true)
    expect(mailReply).not.toHaveBeenCalled()
    expect(calendarCreate).not.toHaveBeenCalled()
  })

  it('whatsapp: reads need no confirmation; send is gated, names the chat and refuses unknown chats', async () => {
    const confirm = vi.fn(async (..._r: any[]) => true)
    const fetchChats = vi.fn(async (..._a: any[]) => [{ id: '34600111222', name: 'Ana', isGroup: false, lastMessageAt: null, lastPreview: '' }])
    const fetchChatMessages = vi.fn(async (..._a: any[]) => [{ id: '1', text: 'hi' }])
    const sendChatMessage = vi.fn(async (..._a: any[]) => ({ id: 'W1' }))
    const providers = { whatsapp: { id: 'whatsapp', name: 'WhatsApp', fetchChats, fetchChatMessages, sendChatMessage } } as unknown as CopilotToolDeps['providers']
    const { deps } = makeDeps({ providers, connectedVenueIds: () => ['whatsapp'], app: { confirm } as unknown as CopilotToolDeps['app'] })
    const exec = makeCopilotExecutor(deps)
    expect((await exec('whatsapp', { action: 'chats' }, 'u1')).content).toContain('Ana')
    await exec('whatsapp', { action: 'read', chat: '34600111222' }, 'u2')
    expect(confirm).not.toHaveBeenCalled()
    // unknown chat: refused before any dialog
    expect((await exec('whatsapp', { action: 'send', chat: '999999', text: 'x' }, 'u3')).isError).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    // declined: nothing sent
    confirm.mockResolvedValueOnce(false)
    const declined = await exec('whatsapp', { action: 'send', chat: '34600111222', text: 'Hola' }, 'u4')
    expect(sendChatMessage).not.toHaveBeenCalled()
    expect((declined.meta as { declined?: boolean }).declined).toBe(true)
    // approved
    const ok = await exec('whatsapp', { action: 'send', chat: '34600111222', text: 'Hola' }, 'u5')
    expect(confirm.mock.calls.at(-1)![0]).toMatchObject({ action: 'whatsappSend', args: { to: 'Ana' } })
    expect(confirm.mock.calls.at(-1)![0].detail).toContain('Hola')
    expect(sendChatMessage).toHaveBeenCalledTimes(1)
    expect(ok.content).toContain('Ana')
  })
})
