// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { makeCopilotExecutor, copilotClientTools, type CopilotToolDeps } from '~/copilot/copilotTools'

// Build a fake app-deps surface for the executor. Providers only need the methods a
// given test exercises; resolveCapable checks `provider[capability]` truthiness, so a
// present method both declares the capability and does the work.
function makeDeps(over: Partial<CopilotToolDeps> = {}) {
  const query = vi.fn(async () => ({ columns: ['n'], rowCount: 1, rows: [{ n: 42 }] }))
  const fetchHistory = vi.fn(async () => [{ time: 1, open: 1, high: 2, low: 0.5, close: 1.5 }, { time: 2, open: 1.5, high: 2, low: 1, close: 1.8 }])
  const placeOrder = vi.fn(async () => ({ status: 'FILLED', units: 100, instrument: 'EUR_USD', price: 1.1 }))
  const closePosition = vi.fn(async () => ({ status: 'CLOSED', units: 100, instrument: 'EUR_USD' }))

  const providers = {
    clickhouse: { id: 'clickhouse', name: 'ClickHouse', query },
    binance: { id: 'binance', name: 'Binance', fetchHistory },
    oanda: { id: 'oanda', name: 'OANDA', placeOrder, closePosition }
  } as unknown as CopilotToolDeps['providers']

  const deps: CopilotToolDeps = {
    providerInfo: () => [
      { id: 'clickhouse', name: 'ClickHouse', connected: true, capabilities: { data: false, account: false, trading: false, query: true, vector: false, social: false } },
      { id: 'oanda', name: 'OANDA', connected: true, capabilities: { data: true, account: true, trading: true, query: false, vector: false, social: false } },
      { id: 'qdrant', name: 'Qdrant', connected: false, capabilities: { data: false, account: false, trading: false, query: false, vector: true, social: false } }
    ],
    runtimeConnFor: () => ({ id: 'conn', venueId: 'x' }) as unknown as ReturnType<CopilotToolDeps['runtimeConnFor']>,
    providers,
    connectedVenueIds: () => ['clickhouse', 'oanda'],
    defaultProviderFor: () => 'binance',
    listWidgets: () => [{ id: 'w1', title: 'BTC chart' }],
    getWidgetState: async () => ({ symbol: 'BTCUSDT' }),
    createWidget: async (_p, title) => ({ id: 'w2', title: title ?? 'New widget' }),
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
    const createWidget = vi.fn(async () => ({ id: 'w9', title: 'BTC vs ETH' }))
    const { deps } = makeDeps({ createWidget })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('create_widget', { prompt: '  chart BTC vs ETH  ', title: '  BTC board  ' }, 'u1')
    expect(createWidget).toHaveBeenCalledWith('chart BTC vs ETH', 'BTC board')
    expect(res.content).toContain('BTC vs ETH')
  })

  it('create_widget rejects an empty prompt before adding anything', async () => {
    const createWidget = vi.fn(async () => ({ id: 'w9', title: 'Should not happen' }))
    const { deps } = makeDeps({ createWidget })
    const exec = makeCopilotExecutor(deps)
    const res = await exec('create_widget', { prompt: '   ' }, 'u1')
    expect(createWidget).not.toHaveBeenCalled()
    expect(res.isError).toBe(true)
    expect(res.content).toContain('requires a prompt')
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
