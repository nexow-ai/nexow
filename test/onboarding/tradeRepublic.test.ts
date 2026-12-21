// @vitest-environment happy-dom
//
// The Trade Republic importer. Every row here is invented: the column names come from a
// third-party guide, so a real export is still the thing to check this against.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

interface Totals {
  cash: number
  rows: number
  from: string
  to: string
  holdings: { isin: string, shares: number, cost: number, costKnown: boolean, price: number | null }[]
  flows: { type: string, sum: number }[]
  notes: string[]
}
const dir = resolve(process.cwd(), 'starter/templates/trade-republic')
const template = JSON.parse(readFileSync(`${dir}/template.json`, 'utf8')) as { activeVersionId: string, versions: { id: string, file: string }[] }
const source = readFileSync(`${dir}/${template.versions.find((v) => v.id === template.activeVersionId)!.file}`, 'utf8')
const { readExport, render } = new Function(
  `${source.replace('export async function render', 'async function render')}\nreturn { readExport, render }`
)() as { readExport: (text: string) => Totals, render: (ctx: unknown) => Promise<void> }

const HEAD = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id,counterparty_name,counterparty_iban,payment_reference,mcc_code'
/** One row from the fields that matter; the rest stay blank. */
function row(date: string, f: Record<string, string>): string {
  const all: Record<string, string> = { datetime: `${date}T10:00:00Z`, date, currency: 'EUR', ...f }
  return HEAD.split(',').map((c) => all[c] ?? '').join(',')
}
const file = (...rows: string[]) => [HEAD, ...rows].join('\n')
const etf = { category: 'TRADING', asset_class: 'FUND', name: '"World, ETF"', symbol: 'IE00TEST0001' }
const deposit = row('2026-01-01', { category: 'CASH', type: 'DEPOSIT', amount: '1000.00', counterparty_name: 'Jane Sample', counterparty_iban: 'DE00SECRET' })
const buy = row('2026-01-02', { ...etf, type: 'BUY', shares: '4', price: '100', amount: '-400.00', fee: '-1.00' })

afterEach(() => { document.body.innerHTML = '' })

describe('readExport', () => {
  it('adds up cash and positions, whatever order the rows come in', () => {
    const out = readExport(file(
      row('2026-03-01', { ...etf, type: 'SELL', shares: '-1', price: '120', amount: '120.00', fee: '-1.00', tax: '-2.00' }),
      buy,
      // Carries the share count it was paid on, which is not a purchase.
      row('2026-02-01', { ...etf, category: 'CASH', type: 'DIVIDEND', shares: '4', amount: '5.00' }),
      deposit
    ))
    expect(out.cash).toBe(721)
    expect(out.holdings).toHaveLength(1)
    expect(out.holdings[0]).toMatchObject({ isin: 'IE00TEST0001', name: 'World, ETF', shares: 3, price: 120 })
    expect(out.holdings[0]!.cost).toBeCloseTo(300.75)
    expect(out).toMatchObject({ rows: 4, from: '2026-01-01', to: '2026-03-01', notes: [] })
  })

  it('reads semicolons, a BOM, CRLF and decimal commas', () => {
    const out = readExport('\uFEFFdate;type;symbol;shares;amount;fee;tax\r\n2026-01-01;DEPOSIT;;;1.234,56;;\r\n2026-01-02;BUY;X;0,5;-50,00;-1,00;\r\n')
    expect(out.cash).toBe(1183.56)
    expect(out.holdings[0]).toMatchObject({ shares: 0.5, price: 100 })
  })

  it('values a bond in euros although it is quoted in percent', () => {
    const out = readExport(file(row('2026-01-02', { ...etf, asset_class: 'BOND', type: 'BUY', shares: '1000', price: '98.5', amount: '-985.00' })))
    expect(out.holdings[0]!.price).toBeCloseTo(0.985)
  })

  it('drops a closed position, and says when the history is incomplete', () => {
    const sell = (shares: string) => row('2026-02-02', { ...etf, type: 'SELL', shares, amount: '400' })
    expect(readExport(file(buy, sell('4')))).toMatchObject({ holdings: [], notes: [] })
    expect(readExport(file(sell('4'))).notes[0]).toMatch(/More sold than bought: World, ETF/)
  })

  it('flags transfers and rows in another currency instead of guessing silently', () => {
    const out = readExport(file(
      row('2026-01-02', { ...etf, category: 'DELIVERY', type: 'TRANSFER_IN', shares: '2' }),
      row('2026-01-03', { category: 'CASH', type: 'CARD', amount: '-9', currency: 'USD' })
    ))
    expect(out.holdings[0]).toMatchObject({ shares: 2, costKnown: false })
    expect(out.cash).toBe(0)
    expect(out.notes).toHaveLength(2)
  })

  it('refuses a file it cannot read', () => {
    expect(() => readExport('a,b\n1,2')).toThrow(/Missing columns: date, type/)
    expect(() => readExport(HEAD)).toThrow(/no transactions/)
    expect(() => readExport(file(row('2026-01-01', { type: 'DEPOSIT', amount: 'abc' })))).toThrow(/Line 2/)
  })
})

describe('the widget', () => {
  it('opens on example figures that say so, are never stored, and give way to an import', async () => {
    const { rows, mount, choose } = await boot()
    expect(mount.textContent).toContain('Example')
    expect(mount.textContent).toContain('World Shares ETF')
    expect(mount.querySelector<HTMLInputElement>('input[type=number]')!.disabled).toBe(true)
    expect(rows.size).toBe(0)
    await choose(file(deposit, buy))
    expect(mount.textContent).not.toMatch(/Example|World Shares ETF|Invented/)
  })

  async function boot() {
    const rows = new Map<string, unknown>()
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const store = {
      list: async () => [...rows].map(([key, value]) => ({ key, value })),
      put: vi.fn(async (key: string, value: unknown) => { rows.set(key, structuredClone(value)) }),
      delete: vi.fn(async (key: string) => { rows.delete(key) })
    }
    await render({ mount, store, onCleanup: () => {} })
    const choose = async (text: string) => {
      const input = mount.querySelector<HTMLInputElement>('input[type=file]')!
      Object.defineProperty(input, 'files', { configurable: true, value: [{ text: async () => text }] })
      input.dispatchEvent(new Event('change'))
      await new Promise((r) => setTimeout(r))
    }
    return { rows, mount, store, choose }
  }

  it('imports, stores no names or IBANs, and lets a price be typed over', async () => {
    const { rows, mount, choose } = await boot()
    await choose(file(deposit, buy))
    expect(mount.textContent).toContain('World, ETF')
    expect(JSON.stringify([...rows])).not.toMatch(/SECRET|Jane/)

    const price = mount.querySelector<HTMLInputElement>('input[type=number]')!
    price.value = '150'
    price.dispatchEvent(new Event('change'))
    await new Promise((r) => setTimeout(r))
    expect(rows.get('price:IE00TEST0001')).toEqual({ schemaVersion: 1, price: 150 })
    expect(mount.textContent).toContain('your price')
  })

  it('keeps the last good import when the next file is wrong', async () => {
    const { rows, mount, choose } = await boot()
    await choose(file(deposit, buy))
    const before = structuredClone(rows.get('import'))
    await choose('not,an,export\n1,2,3')
    expect(mount.querySelector('[role=alert]')?.textContent).toMatch(/Missing columns/)
    expect(mount.textContent).toContain('World, ETF')
    expect(rows.get('import')).toEqual(before)
  })
})
