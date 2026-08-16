export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // LMAX only has 5 instruments — GBP/USD does not exist; use XTI/USD instead
  const INSTRUMENTS = [
    { id: 'eur-usd', label: 'EUR/USD', pipSize: 0.0001, decimals: 5 },
    { id: 'xau-usd', label: 'XAU/USD', pipSize: 0.1,    decimals: 2 },
    { id: 'usd-jpy', label: 'USD/JPY', pipSize: 0.01,   decimals: 3 },
    { id: 'xti-usd', label: 'XTI/USD', pipSize: 0.01,   decimals: 2 },
  ];

  // ── state ─────────────────────────────────────────────────────────────
  const state = {};   // id -> { bid, ask, last, prev, ts, open, high, low }
  INSTRUMENTS.forEach(i => { state[i.id] = { bid: null, ask: null, last: null, prev: null }; });

  // ── DOM ───────────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};height:100%;display:flex;flex-direction:column;overflow:hidden;`;

  // header
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;justify-content:space-between;padding:10px 14px 6px;border-bottom:1px solid ${colors.grid};flex-shrink:0;`;
  header.innerHTML = `
    <span style="font-size:13px;font-weight:700;letter-spacing:.5px;opacity:.9">LMAX FX TAPE</span>
    <span id="lmax-status" style="font-size:11px;opacity:.5;display:flex;align-items:center;gap:5px">
      <span id="lmax-dot" style="width:7px;height:7px;border-radius:50%;background:#888;display:inline-block"></span>
      Connecting…
    </span>`;
  root.appendChild(header);
  const statusEl = header.querySelector('#lmax-status');
  const dotEl    = header.querySelector('#lmax-dot');

  // tape grid
  const grid = document.createElement('div');
  grid.style.cssText = `flex:1;display:grid;grid-template-rows:repeat(${INSTRUMENTS.length},1fr);gap:0;overflow:hidden;`;
  root.appendChild(grid);

  // build rows
  const rows = {};
  INSTRUMENTS.forEach((ins, i) => {
    const row = document.createElement('div');
    row.style.cssText = `
      display:grid;grid-template-columns:90px 1fr 90px 80px;align-items:center;
      padding:0 14px;gap:8px;
      border-bottom:${i < INSTRUMENTS.length - 1 ? `1px solid ${colors.grid}` : 'none'};
      transition:background .15s;`;
    row.innerHTML = `
      <div>
        <div style="font-size:13px;font-weight:700">${ins.label}</div>
        <div style="font-size:10px;opacity:.45;margin-top:1px">${ins.id.toUpperCase()}</div>
      </div>
      <div style="text-align:center">
        <div id="${ins.id}-price" style="font-size:22px;font-weight:600;letter-spacing:-0.5px;font-variant-numeric:tabular-nums">—</div>
        <div style="display:flex;justify-content:center;gap:12px;margin-top:2px">
          <span style="font-size:10px;opacity:.5">BID <span id="${ins.id}-bid" style="opacity:1">—</span></span>
          <span style="font-size:10px;opacity:.5">ASK <span id="${ins.id}-ask" style="opacity:1">—</span></span>
        </div>
      </div>
      <div style="text-align:right">
        <div id="${ins.id}-spread" style="font-size:13px;font-weight:600;font-variant-numeric:tabular-nums">—</div>
        <div style="font-size:10px;opacity:.45;margin-top:1px">spread</div>
      </div>
      <div style="text-align:right;display:flex;flex-direction:column;align-items:flex-end;gap:2px">
        <div id="${ins.id}-arrow" style="font-size:20px;line-height:1">–</div>
        <div id="${ins.id}-chg" style="font-size:10px;font-variant-numeric:tabular-nums;opacity:.6">—</div>
      </div>`;
    grid.appendChild(row);
    rows[ins.id] = row;
  });

  // closed-session notice
  const notice = document.createElement('div');
  notice.id = 'lmax-notice';
  notice.style.cssText = `display:none;text-align:center;padding:8px 14px;font-size:11px;opacity:.5;border-top:1px solid ${colors.grid};flex-shrink:0;`;
  notice.textContent = '⚠ Market session closed — prices will appear when the session reopens';
  root.appendChild(notice);

  // helper: get element by id within root
  const el = id => root.querySelector(`#${id}`);

  function formatPrice(val, decimals) {
    return parseFloat(val).toFixed(decimals);
  }

  function updateRow(ins, tick) {
    const s = state[ins.id];
    const prevLast = s.last;

    s.bid  = parseFloat(tick.best_bid)  || s.bid;
    s.ask  = parseFloat(tick.best_ask)  || s.ask;
    s.last = parseFloat(tick.last_price) || (s.bid && s.ask ? (s.bid + s.ask) / 2 : s.last);
    if (tick.session_open) s.open = parseFloat(tick.session_open);
    if (tick.session_high) s.high = parseFloat(tick.session_high);
    if (tick.session_low)  s.low  = parseFloat(tick.session_low);

    if (s.last === null) return;

    const dir = prevLast === null ? 0 : s.last > prevLast ? 1 : s.last < prevLast ? -1 : 0;
    s.prev = prevLast;

    // mid price display
    const priceEl  = el(`${ins.id}-price`);
    const bidEl    = el(`${ins.id}-bid`);
    const askEl    = el(`${ins.id}-ask`);
    const spreadEl = el(`${ins.id}-spread`);
    const arrowEl  = el(`${ins.id}-arrow`);
    const chgEl    = el(`${ins.id}-chg`);
    const row      = rows[ins.id];

    if (priceEl)  priceEl.textContent  = formatPrice(s.last, ins.decimals);
    if (bidEl && s.bid)   bidEl.textContent  = formatPrice(s.bid,  ins.decimals);
    if (askEl && s.ask)   askEl.textContent  = formatPrice(s.ask,  ins.decimals);

    // spread in pips
    if (s.bid && s.ask && spreadEl) {
      const spreadPips = (s.ask - s.bid) / ins.pipSize;
      spreadEl.textContent = spreadPips.toFixed(1) + ' pips';
    }

    // direction arrow & flash
    const upColor   = '#22c55e';
    const downColor = '#ef4444';
    const flatColor = dark ? 'rgba(255,255,255,.3)' : 'rgba(0,0,0,.25)';

    if (arrowEl) {
      if (dir > 0) {
        arrowEl.textContent = '▲';
        arrowEl.style.color = upColor;
      } else if (dir < 0) {
        arrowEl.textContent = '▼';
        arrowEl.style.color = downColor;
      } else {
        arrowEl.textContent = '–';
        arrowEl.style.color = flatColor;
      }
    }

    // session change %
    if (chgEl && s.open && s.last) {
      const chgPct = ((s.last - s.open) / s.open) * 100;
      const sign = chgPct >= 0 ? '+' : '';
      chgEl.textContent = `${sign}${chgPct.toFixed(2)}%`;
      chgEl.style.color = chgPct > 0 ? upColor : chgPct < 0 ? downColor : '';
    }

    // row flash
    if (dir !== 0) {
      const flashColor = dir > 0
        ? (dark ? 'rgba(34,197,94,.12)' : 'rgba(34,197,94,.10)')
        : (dark ? 'rgba(239,68,68,.12)' : 'rgba(239,68,68,.10)');
      row.style.background = flashColor;
      setTimeout(() => { row.style.background = ''; }, 350);
    }

    // price colour
    if (priceEl) {
      priceEl.style.color = dir > 0 ? upColor : dir < 0 ? downColor : colors.text;
      if (dir !== 0) setTimeout(() => { if (priceEl) priceEl.style.color = colors.text; }, 600);
    }
  }

  // ── WebSocket ─────────────────────────────────────────────────────────
  const WS_URL = 'wss://public-data-api.london-demo.lmax.com/v1/web-socket';
  let ws = null;
  let reconnectTimer = null;
  let sessionClosed = false;
  let activeCount = 0;

  function setStatus(connected) {
    dotEl.style.background = connected ? '#22c55e' : '#f59e0b';
    statusEl.lastChild.textContent = connected ? ' Live' : ' Reconnecting…';
  }

  function connect() {
    ws = new WebSocket(WS_URL);

    ws.onopen = () => {
      setStatus(true);
      // subscribe all instruments
      ws.send(JSON.stringify({
        type: 'SUBSCRIBE',
        channels: [{
          name: 'TICKER',
          instruments: INSTRUMENTS.map(i => i.id)
        }]
      }));
    };

    ws.onmessage = (evt) => {
      let msg;
      try { msg = JSON.parse(evt.data); } catch { return; }

      // ignore pings / subscription confirmations
      if (!msg || msg.type !== 'TICKER') return;

      const ins = INSTRUMENTS.find(i => i.id === msg.instrument_id);
      if (!ins) return;

      // check if session is open (at least one non-null price)
      if (msg.best_bid || msg.best_ask || msg.last_price) {
        activeCount++;
        notice.style.display = 'none';
        sessionClosed = false;
      }

      updateRow(ins, msg);
    };

    ws.onerror = () => { setStatus(false); };
    ws.onclose = () => {
      setStatus(false);
      // reconnect after 4s
      reconnectTimer = setTimeout(connect, 4000);
    };
  }

  // ── seed from REST ticker (best-effort, 204 when closed) ──────────────
  async function seedFromRest() {
    let closedCount = 0;
    await Promise.allSettled(INSTRUMENTS.map(async ins => {
      try {
        const r = await ctx.data.http({
          url: `https://public-data-api.london-demo.lmax.com/v1/ticker/${ins.id}`,
          cacheSeconds: 5
        });
        if (r.status === 200 && r.data) {
          updateRow(ins, r.data);
        } else if (r.status === 204) {
          closedCount++;
        }
      } catch { /* ignore */ }
    }));
    if (closedCount === INSTRUMENTS.length) {
      notice.style.display = 'block';
      dotEl.style.background = '#888';
      const txt = statusEl.lastChild;
      if (txt) txt.textContent = ' Session closed';
    }
  }

  await seedFromRest();
  connect();

  // ── cleanup ───────────────────────────────────────────────────────────
  ctx.onCleanup(() => {
    clearTimeout(reconnectTimer);
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
  });

  // ── theme reactive ─────────────────────────────────────────────────────
  ctx.onThemeChange(theme => {
    root.style.background = theme.colors.background;
    root.style.color = theme.colors.text;
    header.style.borderBottomColor = theme.colors.grid;
    notice.style.borderTopColor = theme.colors.grid;
  });
}
