export async function render(ctx) {
  const C = ctx.theme.colors, dark = ctx.theme.dark;
  const st = ctx.state || {};
  const mut = `color-mix(in srgb, ${C.text} 62%, transparent)`;
  const faint = `color-mix(in srgb, ${C.text} 14%, transparent)`;
  const card = `color-mix(in srgb, ${C.text} 5%, ${C.background})`;
  const OK = '#2fb36b', BAD = '#e5484d', WARN = '#e8a200';
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const unesc = s => { const t = document.createElement('textarea'); t.innerHTML = s; return t.value; };
  const arrOf = (v, ok) => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && (!ok || ok(x))) : []);

  const CATS = ['all', 'animals', 'space', 'fun', 'data', 'quiz'];
    const TILES = [
    { id: 'dog', cat: 'animals', title: '🐶 Random dog', url: 'https://dog.ceo/api/breeds/image/random', chk: d => d.message, parse: d => ({ url: d.message }) },
    { id: 'catfact', cat: 'animals', title: '🐱 Cat fact', url: 'https://catfact.ninja/fact', parse: d => ({ text: d.fact }), chk: d => d.fact },
    { id: 'iss', cat: 'space', title: '🛸 ISS right now', url: 'https://api.wheretheiss.at/v1/satellites/25544', every: 8000, auto: true, chk: d => typeof d.latitude === 'number', parse: d => ({ lat: d.latitude, lng: d.longitude, alt: d.altitude, v: d.velocity, day: d.visibility || (d.daylight === '1' ? 'daylight' : 'eclipsed') }) },
    { id: 'xkcd', cat: 'fun', title: '🎨 Latest xkcd', url: 'https://xkcd.com/info.0.json', chk: d => d.img, parse: d => ({ img: d.img, title: d.title, alt: d.alt, num: d.num }) },
    { id: 'joke', cat: 'fun', title: '🤡 Random joke', url: 'https://v2.jokeapi.dev/joke/Any?safe-mode&type=twopart', chk: d => d.setup, parse: d => ({ setup: d.setup, punch: d.delivery }) },
    { id: 'bored', cat: 'fun', title: '💡 Activity idea', url: 'https://bored-api.appbrewery.com/random', chk: d => d.activity, parse: d => ({ activity: d.activity, kind: d.type, people: d.participants, kids: d.kidFriendly }) },
    { id: 'fx', cat: 'data', title: '💱 USD exchange rates', url: 'https://api.frankfurter.app/latest?from=USD&to=EUR,GBP,JPY,CHF,CAD,AUD', every: 60000, chk: d => d.rates, parse: d => ({ date: d.date, rates: Object.entries(d.rates) }) },
    { id: 'wx', cat: 'data', title: '🌡 London next 48 h', url: 'https://api.open-meteo.com/v1/forecast?latitude=51.51&longitude=-0.13&hourly=temperature_2m&forecast_days=2&timezone=auto', every: 300000, chk: d => d.hourly && d.hourly.temperature_2m, parse: d => ({ t: d.hourly.temperature_2m, time: d.hourly.time }) },
    { id: 'trivia', cat: 'quiz', title: '🧠 Trivia', url: 'https://opentdb.com/api.php?amount=1&category=9&difficulty=easy&type=multiple', chk: d => d.results && d.results[0], parse: d => { const q = d.results[0], c = unesc(q.correct_answer); return { cat: unesc(q.category), q: unesc(q.question), correct: c, answers: [c, ...q.incorrect_answers.map(unesc)].sort(() => Math.random() - .5) }; } }
  ];
  const byId = Object.fromEntries(TILES.map(t => [t.id, t]));

  let pinned = arrOf(st.pinned, x => byId[x]);
  let hidden = arrOf(st.hidden, x => byId[x]);
  let autoOn = arrOf(st.autoOn, x => byId[x]); if (!st.autoOn) autoOn = TILES.filter(t => t.auto).map(t => t.id);
  let cat = CATS.includes(st.cat) ? st.cat : 'all';
  let view = st.view === 'console' ? 'console' : 'tiles';
  let sort = st.sort === 'latency' ? 'latency' : 'default';
  let score = st.score && +st.score.total >= 0 ? { right: +st.score.right || 0, total: +st.score.total } : { right: 0, total: 0 };
  let history = arrOf(st.history, x => /^https:\/\//.test(x)).slice(0, 8);
  let cUrl = typeof st.cUrl === 'string' && /^https:\/\//.test(st.cUrl) ? st.cUrl : TILES[0].url;
  const persist = () => ctx.setState({ pinned, hidden, autoOn, cat, view, sort, score, history, cUrl });

  const S = {}; TILES.forEach(t => { S[t.id] = { loading: true, err: null, vm: null, raw: null, lat: [], at: 0, status: null, bytes: 0, ms: 0, open: false, ans: null, punch: false, seq: 0 }; });
  let track = [], consoleRes = null, disposed = false;

  ctx.mount.style.cssText = `height:100%;overflow:auto;box-sizing:border-box;padding:12px;background:${C.background};color:${C.text};font:13px system-ui,sans-serif;`;
  ctx.mount.innerHTML = `<style>
    .pg *{box-sizing:border-box}
    .pg button{font:inherit;cursor:pointer;color:${C.text};background:transparent;border:1px solid ${faint};border-radius:8px;padding:4px 10px}
    .pg button.on{background:${C.accent};border-color:${C.accent};color:#fff;font-weight:600}
    .pg .ib{padding:1px 7px;font-size:11px;font-family:ui-monospace,monospace}
    .pg .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
    .pg .tile{background:${card};border:1px solid ${faint};border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:6px;min-width:0}
    .pg .tile.pin{border-color:${C.accent}}
    .pg .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px}
    .pg pre,.pg .tree{font:11px ui-monospace,monospace;margin:0;max-height:210px;overflow:auto;background:color-mix(in srgb, ${C.text} 7%, ${C.background});border-radius:8px;padding:8px}
    .pg details{margin-left:10px}.pg summary{cursor:pointer;list-style:none}
    .pg input{flex:1;min-width:160px;padding:6px 10px;border-radius:8px;border:1px solid ${faint};background:transparent;color:${C.text};font:12px ui-monospace,monospace;outline:none}
  </style><div class="pg"><div class="row" id="top"></div><div id="main"></div></div>`;
  const $ = s => ctx.mount.querySelector(s), main = $('#main'), top = $('#top');

  // ── helpers ──────────────────────────────────────────────────────────────
  const ago = at => { if (!at) return ''; const s = Math.round((Date.now() - at) / 1000); return s < 5 ? 'just now' : s < 90 ? s + ' s ago' : Math.round(s / 60) + ' min ago'; };
  const kb = n => n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB';
  const med = a => { if (!a.length) return null; const s = a.map(x => x.ms).sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  function tree(v, depth = 0, k) {
    const label = k != null ? `<span style="color:${dark ? '#ff7b72' : '#d73a49'}">${esc(k)}</span>: ` : '';
    if (v && typeof v === 'object') {
      const ents = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
      if (!ents.length) return `<div style="margin-left:10px">${label}${Array.isArray(v) ? '[]' : '{}'}</div>`;
      return `<details ${depth < 1 ? 'open' : ''}><summary>${label}<span style="color:${mut}">${Array.isArray(v) ? `[${ents.length}]` : `{${ents.length}}`}</span></summary>${ents.slice(0, 40).map(([a, b]) => tree(b, depth + 1, a)).join('')}${ents.length > 40 ? `<div style="margin-left:10px;color:${mut}">… ${ents.length - 40} more</div>` : ''}</details>`;
    }
    const c = typeof v === 'string' ? (dark ? '#a5d6ff' : '#032f62') : v == null ? '#e36209' : (dark ? '#79c0ff' : '#005cc5');
    return `<div style="margin-left:10px">${label}<span style="color:${c}">${esc(typeof v === 'string' ? JSON.stringify(v.length > 140 ? v.slice(0, 140) + '…' : v) : String(v))}</span></div>`;
  }
  function latBars(lat) {
    if (!lat.length) return '';
    const mx = Math.max(...lat.map(x => x.ms), 1), w = 5, g = 2;
    return `<svg width="${lat.length * (w + g)}" height="18" role="img" aria-label="recent latencies">${lat.map((x, i) => { const h = Math.max(2, x.ms / mx * 16); return `<rect x="${i * (w + g)}" y="${18 - h}" width="${w}" height="${h}" rx="1" fill="${x.ok ? OK : BAD}"><title>${Math.round(x.ms)} ms${x.ok ? '' : ' (failed)'}</title></rect>`; }).join('')}</svg>`;
  }
  function spark(vals, w = 260, h = 50) {
    const lo = Math.min(...vals), hi = Math.max(...vals), r = hi - lo || 1;
    const p = vals.map((v, i) => (i ? 'L' : 'M') + (i / (vals.length - 1) * w).toFixed(1) + ' ' + (h - 4 - (v - lo) / r * (h - 8)).toFixed(1)).join('');
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none"><path d="${p}" fill="none" stroke="${C.accent}" stroke-width="2"/></svg><div style="display:flex;justify-content:space-between;font-size:10px;color:${mut}"><span>${lo.toFixed(1)}°</span><span>${hi.toFixed(1)}°</span></div>`;
  }
  function issMap() {
    const W = 360, H = 170, X = l => (l + 180) / 360 * W, Y = l => (90 - l) / 180 * H;
    let g = '';
    for (let l = -150; l <= 150; l += 30) g += `<line x1="${X(l)}" x2="${X(l)}" y1="0" y2="${H}" stroke="${C.text}" opacity=".1"/>`;
    for (let l = -60; l <= 60; l += 30) g += `<line y1="${Y(l)}" y2="${Y(l)}" x1="0" x2="${W}" stroke="${C.text}" opacity="${l ? .1 : .25}"/>`;
    let d = ''; track.forEach((p, i) => { const jump = i && Math.abs(p.lng - track[i - 1].lng) > 180; d += (i && !jump ? 'L' : 'M') + X(p.lng).toFixed(1) + ' ' + Y(p.lat).toFixed(1); });
    const last = track[track.length - 1];
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="border-radius:8px;background:color-mix(in srgb, ${C.accent} 8%, ${C.background})">${g}<path d="${d}" fill="none" stroke="${C.accent}" stroke-width="1.5" opacity=".7"/>${last ? `<circle cx="${X(last.lng)}" cy="${Y(last.lat)}" r="9" fill="${C.accent}" opacity=".25"/><circle cx="${X(last.lng)}" cy="${Y(last.lat)}" r="4" fill="${C.accent}"/>` : ''}</svg>`;
  }

  function tileBody(t, s) {
    if (s.loading && !s.vm) return `<div style="padding:30px;text-align:center;color:${mut}">Calling the API…</div>`;
    if (s.err && !s.vm) return `<div style="padding:16px;text-align:center"><div style="color:${BAD};font-weight:600">${esc(s.err)}</div><div style="color:${mut};font-size:11px;margin:4px 0 8px">This API is a third party and may be down. The rest of the board is unaffected.</div><button data-reload="${t.id}">Retry</button></div>`;
    const v = s.vm;
    switch (t.id) {
      case 'dog': return `<img src="${esc(ctx.image(v.url))}" alt="random dog" style="width:100%;max-height:190px;object-fit:cover;border-radius:8px"><div style="font-size:11px;color:${mut}">${esc((v.url.split('/breeds/')[1] || '').split('/')[0].replace(/-/g, ' '))}</div>`;
      case 'catfact': return `<div style="font-size:14px;line-height:1.5;padding:4px 2px">${esc(v.text)}</div><div style="font-size:11px;color:${mut}">${v.text.length} characters</div>`;
      case 'iss': return `${issMap()}<div style="display:flex;gap:10px;flex-wrap:wrap;font-size:11px;color:${mut}"><span>${v.lat.toFixed(2)}°, ${v.lng.toFixed(2)}°</span><span>${v.alt.toFixed(0)} km</span><span>${(v.v / 3600).toFixed(2)} km/s</span><span>${esc(v.day)}</span><span>${track.length} fixes</span></div>`;
      case 'xkcd': return `<img src="${esc(ctx.image(v.img))}" alt="${esc(v.title)}" style="width:100%;max-height:170px;object-fit:contain;border-radius:6px;background:#fff"><div style="font-weight:600">#${v.num} ${esc(v.title)}</div><div style="font-size:11px;font-style:italic;color:${mut}">${esc(v.alt)}</div>`;
      case 'joke': return `<div style="font-size:14px;font-weight:600">${esc(v.setup)}</div>${s.punch ? `<div style="color:${C.accent};font-size:14px">${esc(v.punch)}</div>` : `<button data-punch="1">Reveal punchline</button>`}`;
      case 'bored': return `<div style="font-size:15px;font-weight:600;line-height:1.4">${esc(v.activity)}</div><div style="display:flex;gap:6px;flex-wrap:wrap">${[v.kind, v.people + ' person' + (v.people === 1 ? '' : 's'), v.kids ? 'kid-friendly' : 'adults'].map(x => `<span style="font-size:11px;padding:2px 8px;border-radius:10px;background:${faint}">${esc(x)}</span>`).join('')}</div>`;
      case 'fx': { const mx = Math.max(...v.rates.map(r => Math.log10(r[1] + 1)), 1); return `<div style="font-size:11px;color:${mut}">1 USD on ${esc(v.date)}</div>` + v.rates.map(([c, r]) => `<div style="display:grid;grid-template-columns:36px 1fr 60px;gap:6px;align-items:center"><span style="font-weight:600">${esc(c)}</span><div style="height:8px;border-radius:4px;background:${faint}"><div style="height:8px;border-radius:4px;background:${C.accent};width:${Math.log10(r + 1) / mx * 100}%"></div></div><span style="text-align:right;font-variant-numeric:tabular-nums">${r}</span></div>`).join(''); }
      case 'wx': return spark(v.t) + `<div style="font-size:11px;color:${mut}">now ${v.t[Math.min(v.t.length - 1, new Date().getHours())]}°C (hourly, London)</div>`;
      case 'trivia': return `<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:${C.accent}">${esc(v.cat)}</div><div style="font-weight:600;line-height:1.4">${esc(v.q)}</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:5px">${v.answers.map((a, i) => { const done = s.ans !== null, right = a === v.correct, bad = done && a === s.ans && !right; return `<button ${done ? 'disabled' : `data-ans="${i}"`} style="text-align:left;font-size:12px;${done && right ? `background:${OK}33;border-color:${OK}` : ''}${bad ? `background:${BAD}33;border-color:${BAD}` : ''}">${esc(a)}</button>`; }).join('')}</div><div style="font-size:11px;color:${mut}">Score ${score.right}/${score.total}${s.ans !== null ? (s.ans === v.correct ? ' · correct' : ' · it was ' + esc(v.correct)) : ''}</div>`;
    }
    return '';
  }

  function tileHtml(t) {
    const s = S[t.id], isPin = pinned.includes(t.id), auto = autoOn.includes(t.id);
    const every = t.every || 30000;
    const stale = s.at && Date.now() - s.at > every * 3;
    const status = s.status == null ? '' : `<span style="color:${s.status === 200 ? OK : BAD};font-weight:700">${s.status}</span> · ${Math.round(s.ms)} ms · ${kb(s.bytes)}`;
    return `<div class="tile ${isPin ? 'pin' : ''}" data-id="${t.id}">
      <div style="display:flex;align-items:center;gap:4px"><b style="flex:1;font-size:13px">${t.title}</b>
        <button class="ib ${isPin ? 'on' : ''}" data-pin="${t.id}" title="Pin to top">★</button>
        <button class="ib ${auto ? 'on' : ''}" data-auto="${t.id}" title="Auto-refresh every ${every / 1000} s">⏱</button>
        <button class="ib" data-reload="${t.id}" title="Call again">↻</button>
        <button class="ib ${s.open ? 'on' : ''}" data-raw="${t.id}" title="Raw JSON">{ }</button></div>
      <div style="font:10px ui-monospace,monospace;color:${mut};word-break:break-all">GET ${esc(t.url)}</div>
      <div style="min-height:120px;display:flex;flex-direction:column;gap:6px;justify-content:center">${tileBody(t, s)}</div>
      ${s.open && s.raw != null ? `<div class="tree">${tree(s.raw)}</div>` : ''}
      <div style="display:flex;align-items:center;gap:8px;font-size:11px;color:${mut}">${latBars(s.lat)}<span data-meta="${t.id}" style="flex:1;text-align:right;${stale || (s.err && s.vm) ? `color:${WARN}` : ''}">${status}${s.at ? ' · ' + (stale || (s.err && s.vm) ? '⚠ ' : '') + ago(s.at) : ''}${s.err && s.vm ? ' · refresh failed' : ''}</span>
        <button class="ib" data-console="${t.id}" title="Open in the console">↗</button></div></div>`;
  }

  function health() {
    const rows = TILES.map(t => { const s = S[t.id], m = med(s.lat); return `<span title="${esc(t.url)}" style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:${mut}"><i style="width:8px;height:8px;border-radius:50%;background:${s.loading && !s.status ? faint : s.err ? BAD : OK}"></i>${t.id}${m != null ? ' ' + Math.round(m) + 'ms' : ''}</span>`; });
    return `<div style="display:flex;gap:10px;flex-wrap:wrap;margin:2px 0 10px">${rows.join('')}</div>`;
  }
  function paintTop() {
    const b = (cond, attr, l) => `<button ${attr} class="${cond ? 'on' : ''}">${l}</button>`;
    top.innerHTML = b(view === 'tiles', 'data-view="tiles"', 'Board') + b(view === 'console', 'data-view="console"', 'Console') +
      (view === 'tiles' ? '<span style="width:6px"></span>' + CATS.map(c => b(cat === c, `data-cat="${c}"`, c)).join('') +
        `<span style="flex:1"></span>${b(sort === 'latency', 'data-sort="1"', 'fastest first')}<button data-reset="1" title="Show every hidden tile and clear pins">reset</button>` : '');
  }
  function paintMain() {
    if (view === 'console') return paintConsole();
    const list = TILES.filter(t => (cat === 'all' || t.cat === cat) && !hidden.includes(t.id));
    list.sort((a, b) => (pinned.includes(b.id) - pinned.includes(a.id)) || (sort === 'latency' ? (med(S[a.id].lat) ?? 1e9) - (med(S[b.id].lat) ?? 1e9) : 0));
    const hid = TILES.filter(t => hidden.includes(t.id));
    main.innerHTML = health() + (list.length ? `<div class="grid">${list.map(tileHtml).join('')}</div>` : `<div style="padding:30px;text-align:center;color:${mut}">No tiles in this category.</div>`) +
      (hid.length ? `<div class="row" style="margin-top:10px;font-size:11px;color:${mut}">Hidden: ${hid.map(t => `<button class="ib" data-show="${t.id}">+ ${t.id}</button>`).join('')}</div>` : '');
  }
  function paintConsole() {
    const r = consoleRes;
    main.innerHTML = `<div class="row"><input id="cu" value="${esc(cUrl)}" placeholder="https://api.example.com/..." aria-label="URL"><button id="send" class="on">Send GET</button></div>
      <div class="row">${TILES.map(t => `<button class="ib" data-console="${t.id}">${t.id}</button>`).join('')}</div>
      ${history.length ? `<div class="row" style="font-size:11px;color:${mut}">Recent: ${history.map((h, i) => `<button class="ib" data-hist="${i}" title="${esc(h)}">${esc(h.replace(/^https:\/\//, '').slice(0, 28))}</button>`).join('')}</div>` : ''}
      ${!r ? `<div style="padding:24px;text-align:center;color:${mut}">Pick an endpoint above or type any keyless https URL that returns JSON.</div>`
        : r.busy ? `<div style="padding:24px;text-align:center;color:${mut}">Calling…</div>`
        : r.err ? `<div style="padding:16px;color:${BAD}">${esc(r.err)}<div style="color:${mut};font-size:11px;margin-top:4px">Some APIs block browsers (CORS) or need a key; the call goes through the host's HTTP proxy.</div></div>`
        : `<div style="font-size:12px;margin-bottom:6px"><b style="color:${r.status >= 200 && r.status < 300 ? OK : BAD}">${r.status}</b> · ${Math.round(r.ms)} ms · ${kb(r.bytes)}</div><div class="tree" style="max-height:340px">${r.data != null && typeof r.data === 'object' ? tree(r.data) : `<pre style="margin:0;white-space:pre-wrap">${esc(String(r.data ?? '(empty body)').slice(0, 4000))}</pre>`}</div>`}`;
  }
  const paint = () => { paintTop(); paintMain(); };
  const paintTile = id => { if (view !== 'tiles') return; const el = main.querySelector(`.tile[data-id="${id}"]`); if (!el) return paintMain(); const tmp = document.createElement('div'); tmp.innerHTML = tileHtml(byId[id]); el.replaceWith(tmp.firstElementChild); const h = main.firstElementChild; if (h && h.nextElementSibling) h.outerHTML = health(); };

  // ── data ─────────────────────────────────────────────────────────────────
  async function load(id) {
    const t = byId[id], s = S[id], seq = ++s.seq, t0 = performance.now();
    s.loading = true; if (!s.vm) paintTile(id);
    try {
      const r = await ctx.data.http({ url: t.url, cacheSeconds: 0 });
      if (seq !== s.seq || disposed) return;
      s.ms = performance.now() - t0; s.status = r.status; s.bytes = JSON.stringify(r.data ?? '').length;
      const ok = r.status === 200 && r.data != null && (!t.chk || t.chk(r.data));
      s.lat = [...s.lat, { ms: s.ms, ok }].slice(-12);
      if (!ok) throw new Error(r.status === 200 ? 'The API answered, but not with the shape this tile expects.' : `The API answered HTTP ${r.status}.`);
      s.raw = r.data; s.vm = t.parse(r.data); s.err = null; s.at = Date.now(); s.ans = null; s.punch = false;
      if (id === 'iss') { track.push({ lat: s.vm.lat, lng: s.vm.lng }); track = track.slice(-60); ctx.emit('iss', { lat: s.vm.lat, lng: s.vm.lng }); }
    } catch (e) {
      if (seq !== s.seq || disposed) return;
      s.err = e.message || String(e); if (!s.lat.length || s.lat[s.lat.length - 1].ok) s.lat = [...s.lat, { ms: performance.now() - t0, ok: false }].slice(-12);
    }
    s.loading = false; paintTile(id);
  }
  async function send(url) {
    url = url.trim();
    if (!/^https:\/\/[^\s]+$/.test(url)) { consoleRes = { err: 'Enter a full https:// URL.' }; return paintMain(); }
    cUrl = url; history = [url, ...history.filter(h => h !== url)].slice(0, 8); persist();
    consoleRes = { busy: true }; paintMain();
    const t0 = performance.now();
    try {
      const r = await ctx.data.http({ url, cacheSeconds: 0 });
      let data = r.data; if (data == null && r.text) { try { data = JSON.parse(r.text); } catch (_) { data = r.text; } }
      consoleRes = { status: r.status, ms: performance.now() - t0, bytes: JSON.stringify(data ?? '').length, data };
      ctx.emit('endpoint', { url, status: r.status });
    } catch (e) { consoleRes = { err: 'Request failed: ' + (e.message || e) }; }
    if (view === 'console') paintMain();
  }

  // ── events ───────────────────────────────────────────────────────────────
  const toggle = (arr, id) => (arr.includes(id) ? arr.filter(x => x !== id) : [...arr, id]);
  ctx.mount.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !ctx.mount.contains(b)) return; const D = b.dataset;
    if (D.view) { view = D.view; persist(); paint(); }
    else if (D.cat) { cat = D.cat; persist(); paint(); }
    else if (D.sort) { sort = sort === 'latency' ? 'default' : 'latency'; persist(); paint(); }
    else if (D.reset) { hidden = []; pinned = []; cat = 'all'; sort = 'default'; persist(); paint(); }
    else if (D.pin) { pinned = toggle(pinned, D.pin); persist(); paintMain(); }
    else if (D.auto) { autoOn = toggle(autoOn, D.auto); persist(); paintTile(D.auto); }
    else if (D.reload) load(D.reload);
    else if (D.raw) { S[D.raw].open = !S[D.raw].open; paintTile(D.raw); }
    else if (D.show) { hidden = hidden.filter(x => x !== D.show); persist(); paintMain(); }
    else if (D.punch) { const id = b.closest('.tile').dataset.id; S[id].punch = true; paintTile(id); }
    else if (D.ans != null && D.ans !== '') { const s = S.trivia, a = s.vm.answers[+D.ans]; s.ans = a; score = { right: score.right + (a === s.vm.correct ? 1 : 0), total: score.total + 1 }; persist(); paintTile('trivia'); ctx.emit('score', score); }
    else if (D.console) { cUrl = byId[D.console].url; view = 'console'; persist(); paint(); send(cUrl); }
    else if (D.hist != null && D.hist !== '') { cUrl = history[+D.hist]; paintMain(); send(cUrl); }
    else if (b.id === 'send') send($('#cu').value);
  });
  ctx.mount.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'cu') send(e.target.value); });
  ctx.mount.addEventListener('contextmenu', e => { const t = e.target.closest('.tile'); if (t) { e.preventDefault(); hidden = [...hidden, t.dataset.id]; persist(); paintMain(); } });

  const sched = setInterval(() => {
    if (view !== 'tiles') return;
    const now = Date.now();
    TILES.forEach(t => { const s = S[t.id]; if (autoOn.includes(t.id) && !hidden.includes(t.id) && !s.loading && now - s.at >= (t.every || 30000)) load(t.id); });
    main.querySelectorAll('[data-meta]').forEach(el => { const s = S[el.dataset.meta]; if (s.at && !el.textContent.includes('refresh failed')) el.innerHTML = el.innerHTML.replace(/ · (⚠ )?(just now|\d+ s ago|\d+ min ago)/, ' · $1' + ago(s.at)); });
  }, 2000);
  ctx.onCleanup(() => { disposed = true; clearInterval(sched); });
  if (typeof ctx.onResume === 'function') ctx.onResume(() => TILES.forEach(t => autoOn.includes(t.id) && load(t.id)));

  paint();
  await Promise.all(TILES.map(t => load(t.id)));
}
