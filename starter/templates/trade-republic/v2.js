// nexow:mobile-ready
// Trade Republic — cash and portfolio from the app's own CSV "Transaction export".
//
// Trade Republic has no public API for holdings, so the user imports the file. It is read
// HERE, with a plain file input: ctx.files.pick would upload it, and it holds IBANs,
// counterparties and card payments. Only the totals below are ever stored.
//
// STORAGE (ctx.store)
//   import        -> { schemaVersion: 1, at, from, to, rows, cash, holdings[], flows[], notes[] }
//                    replaced whole by each import, so re-importing never double-counts
//   price:<isin>  -> { schemaVersion: 1, price }   a price the user typed over the file's
// Until the first import it shows EXAMPLE, marked as such and never stored.
//
// ponytail: valued at the last trade in the file or a typed price. Use ctx.data.history on a
// connected stock venue if live prices are needed (it needs an ISIN -> symbol mapping).

const NEEDED = ['date', 'type', 'symbol', 'shares', 'amount', 'fee', 'tax']

/** RFC 4180 rows; the separator is whichever of , ; tab the header line uses most. */
function csvRows(text) {
  text = text.replace(/^\uFEFF/, '')
  const head = text.split(/\r?\n/, 1)[0]
  const sep = [',', ';', '\t'].sort((a, b) => head.split(b).length - head.split(a).length)[0]
  const rows = []
  let row = [], cell = '', quoted = false
  const endRow = () => { row.push(cell); cell = ''; if (row.some((c) => c.trim())) rows.push(row); row = [] }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false
    } else if (c === '"') quoted = true
    else if (c === sep) { row.push(cell); cell = '' }
    else if (c === '\n') endRow()
    else if (c !== '\r') cell += c
  }
  endRow()
  return rows
}

/** '1234.56', '1.234,56' and '-0,5' -> number; blank -> null; anything else throws. */
function num(raw, line) {
  let s = String(raw ?? '').replace(/[\s\u00A0€]/g, '').replace('\u2212', '-')
  if (!s) return null
  if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.')
  else s = s.replace(/,/g, '')
  const n = Number(s)
  if (!Number.isFinite(n)) throw new Error(`Line ${line}: "${raw}" is not a number.`)
  return n
}

/** The export's text -> the totals this widget keeps. Throws a message fit to show. */
function readExport(text) {
  const [header = [], ...body] = csvRows(text)
  const cols = header.map((h) => h.trim().toLowerCase())
  const missing = NEEDED.filter((n) => !cols.includes(n))
  if (missing.length) throw new Error(`This is not a transaction export I can read. Missing columns: ${missing.join(', ')}.`)
  if (!body.length) throw new Error('The export has no transactions.')

  const rows = body.map((cells, i) => {
    const get = (name) => (cells[cols.indexOf(name)] ?? '').trim()
    const n = (name) => num(get(name), i + 2)
    return {
      when: get('datetime') || get('date'), day: get('date').slice(0, 10),
      category: get('category').toUpperCase(), type: get('type').toUpperCase() || 'OTHER',
      name: get('name'), isin: get('symbol'), kind: get('asset_class').toUpperCase(),
      currency: get('currency').toUpperCase() || 'EUR',
      shares: n('shares'), price: n('price'), amount: n('amount'), fee: n('fee') || 0, tax: n('tax') || 0
    }
  }).sort((a, b) => (a.when < b.when ? -1 : a.when > b.when ? 1 : 0))

  let cash = 0, foreign = 0
  const flows = new Map(), held = new Map(), check = new Set()
  for (const r of rows) {
    if (r.currency !== 'EUR') { foreign++; continue }
    const net = (r.amount || 0) + r.fee + r.tax
    cash += net
    if (net) flows.set(r.type, (flows.get(r.type) || 0) + net)

    // A dividend row can carry the share count it was paid on: only these move a position.
    const trade = r.category === 'TRADING' || /^(BUY|SELL|KAUF|VERKAUF)$/.test(r.type)
    const move = r.category === 'DELIVERY' || r.category === 'CORPORATE_ACTION'
    if (!r.isin || !r.shares || (!trade && !move)) continue
    const size = Math.abs(r.shares)
    let delta = r.shares
    if (/^(BUY|KAUF)$/.test(r.type)) delta = size
    else if (/^(SELL|VERKAUF)$/.test(r.type)) delta = -size
    else {
      if (trade && r.amount) delta = r.amount < 0 ? size : -size
      check.add(r.name || r.isin)
    }
    const h = held.get(r.isin) || { isin: r.isin, name: r.isin, kind: '', shares: 0, cost: 0, costKnown: true, price: null, priced: '' }
    if (r.name) h.name = r.name
    if (r.kind) h.kind = r.kind
    // amount / shares rather than `price`: bonds are quoted in percent, not in euros.
    const unit = r.amount ? Math.abs(r.amount) / size : r.price
    if (trade && unit) { h.price = unit; h.priced = r.day }
    if (delta > 0) {
      h.cost += (unit || 0) * size + Math.abs(r.fee)
      if (!unit) h.costKnown = false // shares moved in with no price: no honest cost or gain
    }
    else if (h.shares > 0) h.cost *= Math.max(0, 1 - size / h.shares)
    h.shares += delta
    held.set(r.isin, h)
  }

  const all = [...held.values()]
  const short = all.filter((h) => h.shares < -1e-6).map((h) => h.name)
  const notes = []
  if (short.length) notes.push(`More sold than bought: ${short.join(', ')}. Export again with the period "since account opening".`)
  if (check.size) notes.push(`Transfers or corporate actions, compare the share count with the app: ${[...check].join(', ')}.`)
  if (foreign) notes.push(`${foreign} rows are not in EUR and were left out.`)
  const days = rows.map((r) => r.day).filter(Boolean)
  return {
    schemaVersion: 1, from: days[0] || '', to: days[days.length - 1] || '', rows: rows.length,
    cash: Math.round(cash * 100) / 100,
    holdings: all.filter((h) => h.shares > 1e-6),
    flows: [...flows].map(([type, sum]) => ({ type, sum: Math.round(sum * 100) / 100 })).sort((a, b) => Math.abs(b.sum) - Math.abs(a.sum)),
    notes
  }
}

// Every name, ISIN and figure here is invented.
const EXAMPLE = readExport(`date,category,type,asset_class,name,symbol,shares,price,amount,fee,tax
2025-09-01,CASH,DEPOSIT,,,,,,12000,,
2025-09-03,TRADING,BUY,FUND,World Shares ETF,XX0000000001,40,92.10,-3684.00,-1,
2025-10-02,TRADING,BUY,STOCK,Example Motors,XX0000000002,12,148.00,-1776.00,-1,
2025-11-03,TRADING,BUY,FUND,Clean Energy ETF,XX0000000003,150,8.40,-1260.00,-1,
2025-12-01,CASH,INTEREST,,,,,,31.80,,-8.39
2026-01-05,TRADING,BUY,FUND,World Shares ETF,XX0000000001,10,101.35,-1013.50,-1,
2026-01-15,CASH,DIVIDEND,STOCK,Example Motors,XX0000000002,12,,21.60,,-5.70
2026-02-02,TRADING,SELL,STOCK,Example Motors,XX0000000002,-4,171.20,684.80,-1,
2026-02-10,TRADING,SELL,FUND,Clean Energy ETF,XX0000000003,-50,7.65,382.50,-1,
2026-02-14,CASH,CARD_PAYMENT,,,,,,-318.45,,`)

export async function render(ctx) {
  // File contents only ever reach the page as text nodes.
  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) k in el ? (el[k] = v) : el.setAttribute(k, v)
    el.append(...kids.filter((k) => k !== null))
    return el
  }
  const eur = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' })
  const qty = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 })
  const signed = (n) => (n > 0 ? '+' : '') + eur.format(n)
  const label = (type) => type.charAt(0) + type.slice(1).toLowerCase().replace(/_/g, ' ')

  let data = null, prices = {}, error = '', alive = true
  ctx.onCleanup(() => { alive = false })
  try {
    for (const { key, value } of await ctx.store.list()) {
      if (key === 'import') data = value
      else if (key.startsWith('price:')) prices[key.slice(6)] = value.price
    }
  } catch (e) { error = `Could not load your saved import: ${e.message}` }

  const picker = h('input', { type: 'file', accept: '.csv,text/csv', hidden: true })
  picker.addEventListener('change', async () => {
    const file = picker.files[0]
    if (!file) return
    try {
      const next = { ...readExport(await file.text()), at: Date.now() }
      await ctx.store.put('import', next)
      data = next
      error = ''
    } catch (e) { error = e.message }
    picker.value = ''
    draw()
  })

  async function setPrice(isin, raw) {
    const price = Number(raw)
    const key = `price:${isin}`
    try {
      if (raw !== '' && price >= 0) { await ctx.store.put(key, { schemaVersion: 1, price }); prices[isin] = price }
      else { await ctx.store.delete(key); delete prices[isin] }
      error = ''
    } catch (e) { error = `Price not saved: ${e.message}` }
    draw()
  }

  const style = h('style', {}, `
    .tr{height:100%;overflow:hidden auto;box-sizing:border-box;container-type:inline-size;overscroll-behavior:contain;touch-action:manipulation;-webkit-tap-highlight-color:transparent;
      padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left))}
    .tr button{min-height:44px;flex:none}
    .tr>*{flex-shrink:0}
    .tr table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
    .tr th,.tr td{padding:6px 4px;text-align:right;border-bottom:1px solid var(--nexow-border);white-space:nowrap}
    .tr th{font-size:12px;font-weight:500;color:var(--nexow-muted)}
    .tr th:first-child,.tr td:first-child{text-align:left;white-space:normal}
    .tr input[type=number]{width:104px;min-height:44px;box-sizing:border-box;font-size:16px;text-align:right}
    .tr .stats{display:flex;flex-wrap:wrap;gap:8px}
    .tr .stats .nx-card{flex:1 1 105px;min-width:max-content;box-sizing:border-box;padding:8px}.tr .stats .nx-stat{font-size:16px}
    .tr .wide{overflow-x:auto}
    .tr .gain{color:var(--nexow-up)}.tr .loss{color:var(--nexow-down)}
    @container (max-width:559px){
      .tr .holdings thead{display:none}
      .tr .holdings tr{display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px 8px;padding:10px 0;border-bottom:1px solid var(--nexow-border)}
      .tr .holdings td{padding:0;border:0;text-align:left}
      .tr .holdings td:nth-child(1){grid-area:1/1/2/3}
      .tr .holdings td:nth-child(2){grid-area:1/3;text-align:right;font-weight:600}
      .tr .holdings td:nth-child(3){grid-area:2/3;text-align:right}
      .tr .holdings td:nth-child(4){grid-area:2/1}
      .tr .holdings td:nth-child(6){grid-area:2/2}
      .tr .holdings td:nth-child(5){grid-area:3/1/4/4;display:flex;align-items:center;gap:8px}
      .tr .holdings td:nth-child(n+3)::before{content:attr(data-label);display:block;font-size:12px;font-weight:400;color:var(--nexow-muted)}
    }
    @media (prefers-reduced-motion:reduce){.tr *{animation:none!important;transition:none!important}}`)
  const app = h('div', { className: 'tr nx-stack' })
  ctx.mount.append(style, picker, app)

  const stat = (name, value) => h('div', { className: 'nx-card' },
    h('div', { className: 'nx-label' }, name), h('div', { className: 'nx-stat' }, value))
  const table = (heads, rows, name = '') => h('div', { className: `wide ${name}` }, h('table', {},
    h('thead', {}, h('tr', {}, ...heads.map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, ...rows)))

  function draw() {
    if (!alive) return // a file or a save can finish after the widget is gone
    const button = h('button', { type: 'button', onclick: () => picker.click() }, data ? 'Import again' : 'Import CSV')
    const alert = error ? h('div', { role: 'alert', className: 'loss' }, error) : null
    const shown = data || EXAMPLE
    const lines = shown.holdings.map((p) => {
      const price = prices[p.isin] ?? p.price
      return { ...p, now: price, value: price === null ? null : price * p.shares }
    }).sort((a, b) => (b.value || 0) - (a.value || 0))
    const value = lines.reduce((sum, p) => sum + (p.value || 0), 0)

    app.replaceChildren(
      h('div', { className: 'nx-row nx-between' },
        h('div', { className: 'nx-row' }, h('strong', {}, 'Trade Republic'), ...(data ? [] : [h('span', { className: 'nx-chip' }, 'Example')])), button),
      ...(alert ? [alert] : []),
      ...(data ? [] : [h('div', { className: 'nx-small nx-muted' },
        'Invented figures. To see yours, in the Trade Republic app open profile → Account statements → Transaction export, period "since account opening". The file is read on this device and never uploaded.')]),
      h('div', { className: 'stats' }, stat('Portfolio', eur.format(value)), stat('Cash', eur.format(shown.cash)), stat('Total', eur.format(value + shown.cash))),
      ...shown.notes.map((n) => h('div', { className: 'nx-small', role: 'note' }, `⚠ ${n}`)),
      lines.length ? table(['Holding', 'Value', 'Gain', 'Shares', 'Price', 'Avg cost'], lines.map((p) => {
        const gain = p.value === null || !p.costKnown ? null : p.value - p.cost
        const input = h('input', { type: 'number', min: '0', step: 'any', disabled: !data, value: p.now === null ? '' : String(+p.now.toFixed(4)) })
        input.setAttribute('aria-label', `Price of ${p.name}`)
        input.addEventListener('change', () => setPrice(p.isin, input.value))
        return h('tr', {},
          h('td', {}, p.name, h('div', { className: 'nx-small nx-muted' }, p.isin)),
          h('td', {}, p.value === null ? '–' : eur.format(p.value)),
          h('td', { 'data-label': 'Gain', className: gain > 0 ? 'gain' : gain < 0 ? 'loss' : '' }, gain === null ? '–' : signed(gain)),
          h('td', { 'data-label': 'Shares' }, qty.format(p.shares)),
          h('td', { 'data-label': 'Price' }, input, h('div', { className: 'nx-small nx-muted' }, p.isin in prices ? 'your price' : p.priced ? `trade ${p.priced}` : 'no price')),
          h('td', { 'data-label': 'Avg cost' }, p.costKnown ? eur.format(p.cost / p.shares) : '–'))
      }), 'holdings') : h('div', { className: 'nx-muted' }, 'No open positions in this export.'),
      table(['Cash movements', 'Net'], shown.flows.map((f) => h('tr', {}, h('td', {}, label(f.type)), h('td', {}, signed(f.sum))))),
      h('div', { className: 'nx-small nx-muted' },
        `${shown.rows} transactions, ${shown.from} to ${shown.to}. Prices are your last trade in the file, not live: type over one to update it, clear it to go back.`))
  }
  draw()
}
