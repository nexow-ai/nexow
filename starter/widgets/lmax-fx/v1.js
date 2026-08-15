export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const INSTRUMENTS = [
    { id: 'eur-usd', label: 'EUR/USD', pipFactor: 10000, decimals: 5 },
    { id: 'gbp-usd', label: 'GBP/USD', pipFactor: 10000, decimals: 5 },
    { id: 'usd-jpy', label: 'USD/JPY', pipFactor:   100, decimals: 3 },
    { id: 'xau-usd', label: 'XAU/USD', pipFactor:    10, decimals: 2 },
  ];

  const BASE = 'https://public-data-api.london-demo.lmax.com';

  // ── State ──────────────────────────────────────────────────────────────────
  const state = {};   // id -> { bid, ask, last, prevLast, ts, closed }
  INSTRUMENTS.forEach(i => { state[i.id] = { bid: null, ask: null, last: null, prevLast: null, ts: null, closed: false }; });

  // ── DOM ────────────────────────────────────────────────────────────────────
  const root = ctx.mount;
  root.innerHTML = '';
  Object.assign(root.style, { fontFamily: 'system-ui,sans-serif', background: colors.background, color: colors.text, display: 'flex', flexDirection: 'column', height: '100%', boxSizing: 'border-box', overflow: 'hidden' });

  // Header
  const header = document.createElement('div');
  Object.assign(header.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px 6px', borderBottom: `1px solid ${colors.grid}` });
  header.innerHTML = `<span style="font-size:13px;font-weight:700;letter-spacing:.06em;opacity:.9">LMAX FX TAPE</span><span id="lmax-status" style="font-size:11px;opacity:.5;letter-spacing:.04em">CONNECTING…</span>`;
  root.appendChild(header);
  const statusEl = root.querySelector('#lmax-status');

  // Cards container
  const grid = document.createElement('div');
  Object.assign(grid.style, { flex: '1', display: 'flex', flexDirection: 'column', justifyContent: 'space-around', padding: '6px 10px', gap: '4px', overflow: 'hidden' });
  root.appendChild(grid);

  // Build one card per instrument
  const cards = {};
  INSTRUMENTS.forEach(ins => {
    const card = document.createElement('div');
    Object.assign(card.style, {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '8px 12px', borderRadius: '8px', gap: '6px',
      background: dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.04)',
      transition: 'background .15s',
    });

    const lhs = document.createElement('div');
    Object.assign(lhs.style, { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '72px' });
    lhs.innerHTML = `<span style="font-size:12px;font-weight:700;letter-spacing:.05em">${ins.label}</span><span class="spread" style="font-size:10px;opacity:.5">— pips</span>`;

    const mid = document.createElement('div');
    Object.assign(mid.style, { display: 'flex', flexDirection: 'column', alignItems: 'center', flex: '1', gap: '2px' });
    mid.innerHTML = `
      <div style="display:flex;gap:10px;align-items:baseline">
        <span class="bid-label" style="font-size:9px;opacity:.45;letter-spacing:.06em">BID</span>
        <span class="bid" style="font-size:11px;opacity:.7">—</span>
        <span class="ask-label" style="font-size:9px;opacity:.45;letter-spacing:.06em">ASK</span>
        <span class="ask" style="font-size:11px;opacity:.7">—</span>
      </div>`;

    const rhs = document.createElement('div');
    Object.assign(rhs.style, { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', minWidth: '90px' });
    rhs.innerHTML = `
      <div style="display:flex;align-items:center;gap:5px">
        <span class="arrow" style="font-size:14px;line-height:1">—</span>
        <span class="price" style="font-size:20px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.01em">—</span>
      </div>
      <span class="time" style="font-size:9px;opacity:.35">—</span>`;

    card.appendChild(lhs);
    card.appendChild(mid);
    card.appendChild(rhs);
    grid.appendChild(card);
    cards[ins.id] = { card, lhs, mid, rhs };
  });

  // Footnote
  const foot = document.createElement('div');
  Object.assign(foot.style, { padding: '4px 14px 8px', fontSize: '10px', opacity: '.35', letterSpacing: '.04em' });
  foot.textContent = 'LMAX EXCHANGE · LONDON-DEMO · PUBLIC DATA';
  root.appendChild(foot);

  // ── Render a single card ───────────────────────────────────────────────────
  function renderCard(ins) {
    const s = state[ins.id];
    const { card, lhs, rhs, mid } = cards[ins.id];
    const spreadEl = lhs.querySelector('.spread');
    const bidEl    = mid.querySelector('.bid');
    const askEl    = mid.querySelector('.ask');
    const arrowEl  = rhs.querySelector('.arrow');
    const priceEl  = rhs.querySelector('.price');
    const timeEl   = rhs.querySelector('.time');

    if (s.closed || s.bid === null) {
      spreadEl.textContent = 'session closed';
      bidEl.textContent = '—';
      askEl.textContent = '—';
      arrowEl.textContent = '—';
      arrowEl.style.color = colors.text;
      priceEl.textContent = '—';
      priceEl.style.color = colors.text;
      timeEl.textContent = s.closed ? 'CLOSED' : '…';
      return;
    }

    const bid = parseFloat(s.bid);
    const ask = parseFloat(s.ask);
    const last = parseFloat(s.last);
    const spread = ((ask - bid) * ins.pipFactor).toFixed(1);
    spreadEl.textContent = `${spread} pips`;

    bidEl.textContent = bid.toFixed(ins.decimals);
    askEl.textContent = ask.toFixed(ins.decimals);
    priceEl.textContent = last.toFixed(ins.decimals);

    // Direction
    let dir = 0;
    if (s.prevLast !== null) {
      const prev = parseFloat(s.prevLast);
      if (last > prev) dir = 1;
      else if (last < prev) dir = -1;
    }
    arrowEl.textContent = dir === 1 ? '▲' : dir === -1 ? '▼' : '◆';
    const col = dir === 1 ? colors.up : dir === -1 ? colors.down : colors.text;
    arrowEl.style.color = col;
    priceEl.style.color = col;

    // Timestamp
    if (s.ts) {
      const d = new Date(s.ts);
      timeEl.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    // Flash
    card.style.background = dir === 1
      ? (dark ? 'rgba(0,200,80,.12)' : 'rgba(0,160,60,.08)')
      : dir === -1
      ? (dark ? 'rgba(220,50,50,.12)' : 'rgba(200,0,0,.08)')
      : (dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.04)');
    setTimeout(() => {
      card.style.background = dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.04)';
    }, 400);
  }

  // ── WebSocket ──────────────────────────────────────────────────────────────
  let ws = null;
  let wsAlive = false;
  let reconnectTimer = null;
  let heartbeatTimer = null;

  function connect() {
    if (ws) { try { ws.close(); } catch (_) {} }

    statusEl.textContent = 'CONNECTING…';
    ws = new WebSocket(`wss://public-data-api.london-demo.lmax.com/v1/web-socket`);

    ws.addEventListener('open', () => {
      wsAlive = true;
      statusEl.textContent = 'LIVE';
      const sub = JSON.stringify({
        type: 'SUBSCRIBE',
        channels: [{ name: 'TICKER', instruments: INSTRUMENTS.map(i => i.id) }]
      });
      ws.send(sub);

      // heartbeat watchdog — server pings every ~3s; if silent for 10s, reconnect
      clearTimeout(heartbeatTimer);
      heartbeatTimer = setTimeout(() => { if (wsAlive) reconnect(); }, 10000);
    });

    ws.addEventListener('message', (ev) => {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = setTimeout(() => reconnect(), 10000);

      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }

      if (msg.type === 'TICKER' && msg.instrument_id) {
        const id = msg.instrument_id;
        const s = state[id];
        if (!s) return;
        const prevLast = s.last;
        s.bid = msg.best_bid ?? s.bid;
        s.ask = msg.best_ask ?? s.ask;
        s.last = msg.last_price ?? msg.best_bid ?? s.last;
        s.prevLast = prevLast;
        s.ts = msg.timestamp ?? Date.now();
        s.closed = false;
        const ins = INSTRUMENTS.find(i => i.id === id);
        if (ins) renderCard(ins);
      }
    });

    ws.addEventListener('error', () => {
      statusEl.textContent = 'ERROR';
    });

    ws.addEventListener('close', (ev) => {
      wsAlive = false;
      clearTimeout(heartbeatTimer);
      if (ev.code !== 1000) {
        statusEl.textContent = 'RECONNECTING…';
        reconnect();
      }
    });
  }

  function reconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 3000);
  }

  // ── Fallback: poll REST if WS gives nothing after 5s ──────────────────────
  // Also seeds the initial display quickly
  async function pollOnce() {
    let anyOpen = false;
    await Promise.all(INSTRUMENTS.map(async (ins) => {
      const r = await ctx.data.http({ url: `${BASE}/v1/ticker/${ins.id}`, cacheSeconds: 2 });
      if (r.status === 204) {
        state[ins.id].closed = true;
        renderCard(ins);
      } else if (r.status === 200 && r.data) {
        const d = r.data;
        const s = state[ins.id];
        const prevLast = s.last;
        s.bid = d.best_bid ?? s.bid;
        s.ask = d.best_ask ?? s.ask;
        s.last = d.last_price ?? d.best_bid ?? s.last;
        s.prevLast = prevLast !== s.last ? prevLast : null;
        s.ts = d.timestamp ?? Date.now();
        s.closed = false;
        anyOpen = true;
        renderCard(ins);
      }
    }));
    return anyOpen;
  }

  // Seed immediately from REST
  pollOnce().then(anyOpen => {
    if (!anyOpen) statusEl.textContent = 'SESSION CLOSED';
  });

  // Then connect WebSocket for live updates
  connect();

  // Fallback REST poll every 2s (in case WS is silent / session closed)
  let pollInterval = setInterval(async () => {
    if (!wsAlive) {
      const anyOpen = await pollOnce();
      statusEl.textContent = anyOpen ? 'POLLING' : 'SESSION CLOSED';
    }
  }, 2000);

  ctx.onThemeChange(t => {
    root.style.background = t.colors.background;
    root.style.color = t.colors.text;
    header.style.borderBottom = `1px solid ${t.colors.grid}`;
  });

  ctx.onCleanup(() => {
    clearInterval(pollInterval);
    clearTimeout(reconnectTimer);
    clearTimeout(heartbeatTimer);
    if (ws) { try { ws.close(1000); } catch (_) {} }
  });
}
