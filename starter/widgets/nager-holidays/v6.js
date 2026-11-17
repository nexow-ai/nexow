export async function render(ctx) {
  const C = ctx.theme.colors, dark = !!ctx.theme.dark;
  const UP = C.up || '#22c55e', B_COL = '#a855f7', AMB = '#f59e0b', GRID = C.grid || '#8884';
  const TINT = dark ? '#ffffff0d' : '#0000000a';
  const st = ctx.state || {};
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DOWN3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const TABS = [['list', 'Holidays'], ['year', 'Year'], ['bridge', 'Bridge'], ['stats', 'Stats']];
  const FILTERS = [['all', 'All'], ['upcoming', 'Upcoming'], ['shared', 'Shared'], ['lw', 'Long wknd'], ['regional', 'Regional']];
  const okCc = v => /^[A-Z]{2}$/.test(v);
  let ccA = okCc(st.ccA) ? st.ccA : 'US', ccB = okCc(st.ccB) ? st.ccB : 'GB';
  let year = Number(st.year) > 1900 ? Number(st.year) : new Date().getFullYear();
  let vac = Math.min(14, Math.max(1, Number(st.vacDays) || 3));
  let tab = TABS.some(t => t[0] === st.tab) ? st.tab : 'list';
  let filter = FILTERS.some(f => f[0] === st.filter) ? st.filter : 'all';
  let sort = st.sort === 'name' ? 'name' : 'date';
  let bsort = st.bsort === 'value' ? 'value' : 'long';
  let pin = st.pin && st.pin.date && okCc(st.pin.cc) ? st.pin : null;
  const S = { A: { hol: [], lw: [], err: null }, B: { hol: [], lw: [], err: null } };
  let countries = [], fetchedAt = 0, busy = false;
  const cache = new Map();

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const parse = s => new Date(s + 'T12:00:00Z');
  const dow = s => parse(s).getUTCDay();
  const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
  const fmt = s => `${DOWN3[dow(s)]}, ${MON[+s.slice(5, 7) - 1]} ${+s.slice(8)}`;
  const todayS = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const until = s => Math.round((parse(s) - parse(todayS())) / 864e5);
  const lwSet = lw => { const s = new Set(); lw.forEach(w => { for (let d = w.startDate; d <= w.endDate; d = addDays(d, 1)) s.add(d); }); return s; };
  const save = p => { try { ctx.setState(p); } catch (e) {} };

  const style = `<style>
  .nh{display:flex;flex-direction:column;height:100%;background:${C.background};color:${C.text};font:13px system-ui,sans-serif;overflow:hidden;box-sizing:border-box}
  .nh *{box-sizing:border-box}.nh button{font:inherit;color:inherit;cursor:pointer}
  .nh .bar{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:6px 10px;border-bottom:1px solid ${GRID};flex-shrink:0}
  .nh input{width:48px;padding:3px 5px;border-radius:5px;border:1px solid ${GRID};background:${TINT};color:${C.text};text-transform:uppercase;font-size:13px}
  .nh .sb{border:1px solid ${GRID};background:none;border-radius:5px;min-width:24px;height:24px}
  .nh .tabs{display:flex;border-bottom:1px solid ${GRID};flex-shrink:0}
  .nh .tab{flex:1;padding:6px 4px;text-align:center;font-size:12px;border:0;border-bottom:2px solid transparent;background:none;opacity:.65}
  .nh .tab.on{opacity:1;font-weight:700;border-bottom-color:${C.accent}}
  .nh .main{flex:1;overflow:auto;padding:8px}
  .nh .hero{display:flex;gap:8px;margin-bottom:8px}
  .nh .card{flex:1;min-width:0;border-radius:8px;padding:7px 10px;background:${TINT}}
  .nh .lbl{font-size:10px;opacity:.6;text-transform:uppercase;letter-spacing:.04em}
  .nh .big{font-size:22px;font-weight:800;color:${C.accent}}
  .nh .chips{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px}
  .nh .chip{border:1px solid ${GRID};background:none;border-radius:11px;padding:2px 8px;font-size:11px}
  .nh .chip.on{background:${C.accent};color:#fff;border-color:${C.accent}}
  .nh .cols{display:flex;gap:8px}.nh .col{flex:1;min-width:0}
  .nh .ch{font-size:11px;font-weight:700;text-align:center;padding:4px;border-radius:5px;background:${TINT};margin-bottom:3px}
  .nh .it{display:block;width:100%;text-align:left;border:0;border-left:3px solid transparent;border-bottom:1px solid ${GRID}55;background:none;padding:5px 7px}
  .nh .it.sh{border-left-color:${C.accent}}.nh .it.lw{border-left-color:${UP}}.nh .it.pin{background:${AMB}22}
  .nh .it .d{font-size:10px;opacity:.6}.nh .it .n{font-size:12px;font-weight:600}
  .nh .tag{font-size:9px;padding:1px 4px;border-radius:3px;margin-right:3px;background:${GRID};text-transform:uppercase}
  .nh .msg{padding:14px 8px;text-align:center;opacity:.75;font-size:12px}
  .nh .mg{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px}
  .nh .dg{display:grid;grid-template-columns:repeat(7,1fr);gap:1px}
  .nh .dc{font-size:9px;text-align:center;padding:2px 0;border-radius:3px;border:0;background:none;color:inherit}
  .nh .dc.h{font-weight:700}.nh .dc.t{outline:1.5px solid ${C.accent}}.nh .dc.p{outline:2px solid ${AMB}}.nh .dc.w{opacity:.45}
  .nh .leg{display:flex;gap:10px;flex-wrap:wrap;font-size:10px;margin-bottom:6px}
  .nh .leg i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:3px;vertical-align:-1px}
  .nh .plan{border-radius:8px;padding:8px 10px;margin-bottom:6px;background:${TINT};border-left:4px solid ${AMB}}
  .nh h4{margin:8px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;opacity:.6}
  .nh .kpi{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}.nh .kpi .card{min-width:80px}
  .nh .kpi b{display:block;font-size:18px}
  </style>`;

  ctx.mount.innerHTML = `${style}<div class="nh">
    <div class="bar"><span class="lbl">A</span><input id="a" maxlength="2" list="cl" title="ISO country code"><span class="lbl" style="margin-left:4px">B</span><input id="b" maxlength="2" list="cl" title="ISO country code"><datalist id="cl"></datalist>
      <span style="margin-left:auto;display:flex;gap:3px;align-items:center"><button class="sb" id="yp">&lsaquo;</button><b id="yl"></b><button class="sb" id="yn">&rsaquo;</button><button class="sb" id="rf" title="Refresh">&#8635;</button></span>
      <span id="age" style="font-size:10px;opacity:.7;width:100%;text-align:right"></span></div>
    <div class="tabs" id="tabs"></div><div class="main" id="main"></div></div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  $('a').value = ccA; $('b').value = ccB; $('yl').textContent = year;

  // ---- data (each source isolated) ----
  async function getJ(url, ttl) {
    const r = await ctx.data.http({ url, cacheSeconds: ttl });
    return r || { status: 0 };
  }
  async function fetchHol(cc, yr) {
    const k = cc + yr;
    const [h, l] = await Promise.allSettled([getJ(`https://date.nager.at/api/v3/PublicHolidays/${yr}/${cc}`, 600), getJ(`https://date.nager.at/api/v3/LongWeekend/${yr}/${cc}`, 600)]);
    if (h.status !== 'fulfilled') throw new Error('Nager.Date is unreachable right now');
    const r = h.value;
    if (r.status === 404) throw new Error(`No data for '${cc}' — check the country code`);
    if (r.status !== 200 || !Array.isArray(r.data)) throw new Error(`Nager.Date answered ${r.status || 'nothing'} for '${cc}'`);
    const lw = l.status === 'fulfilled' && l.value.status === 200 && Array.isArray(l.value.data) ? l.value.data : [];
    const out = { hol: r.data.slice().sort((a, b) => (a.date < b.date ? -1 : 1)), lw };
    cache.set(k, out);
    return out;
  }
  async function load() {
    busy = true; paintAge();
    const [a, b, c] = await Promise.allSettled([fetchHol(ccA, year), fetchHol(ccB, year), countries.length ? Promise.resolve(null) : getJ('https://date.nager.at/api/v3/AvailableCountries', 86400)]);
    [[a, 'A', ccA], [b, 'B', ccB]].forEach(([r, k, cc]) => {
      if (r.status === 'fulfilled') S[k] = { ...r.value, err: null };
      else { const old = cache.get(cc + year); S[k] = { hol: old ? old.hol : [], lw: old ? old.lw : [], err: r.reason && r.reason.message || 'Failed' }; }
    });
    if (c.status === 'fulfilled' && c.value && Array.isArray(c.value.data)) {
      countries = c.value.data;
      $('cl').innerHTML = countries.map(x => `<option value="${esc(x.countryCode)}">${esc(x.name)}</option>`).join('');
    }
    if (a.status === 'fulfilled' || b.status === 'fulfilled') fetchedAt = Date.now();
    busy = false; paint();
  }
  const cname = cc => { const f = countries.find(x => x.countryCode === cc); return f ? f.name : cc; };

  // ---- views ----
  function hero() {
    const t = todayS();
    const card = (k, cc) => {
      const s = S[k];
      if (s.err) return `<div class="card"><div class="lbl">${cc}</div><div class="msg" style="padding:6px 0">${esc(s.err)}</div></div>`;
      const p = pin && pin.cc === cc && pin.date >= t ? pin : null;
      const h = p ? { date: p.date, localName: p.name } : s.hol.find(x => x.date >= t);
      if (!h) return `<div class="card"><div class="lbl">${cc}</div><div style="opacity:.7;margin-top:4px">No more holidays in ${year}</div></div>`;
      const d = until(h.date);
      return `<div class="card"><div class="lbl">${p ? '&#9733; pinned · ' : 'next · '}${esc(cname(cc))}</div><div class="big">${d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : d < 0 ? Math.abs(d) + 'd ago' : d + ' days'}</div><div style="font-weight:600">${esc(h.localName)}</div><div style="font-size:11px;opacity:.6">${fmt(h.date)}</div></div>`;
    };
    return `<div class="hero">${card('A', ccA)}${card('B', ccB)}</div>`;
  }
  function pinBtn(cc, h) { return `data-pin="${cc}|${h.date}|${esc(h.localName)}"`; }
  function listView() {
    const t = todayS(), sa = new Set(S.A.hol.map(h => h.date)), sb = new Set(S.B.hol.map(h => h.date));
    const col = (k, cc, other, lws) => {
      const s = S[k];
      let rows = s.hol.filter(h => filter === 'upcoming' ? h.date >= t : filter === 'shared' ? other.has(h.date) : filter === 'lw' ? lws.has(h.date) : filter === 'regional' ? !h.global : true);
      if (sort === 'name') rows = rows.slice().sort((a, b) => a.localName.localeCompare(b.localName));
      const body = s.err ? `<div class="msg">&#9888; ${esc(s.err)}</div>` : !s.hol.length ? `<div class="msg">No holidays listed for ${cc} in ${year}</div>` : !rows.length ? `<div class="msg">Nothing matches this filter</div>`
        : rows.map(h => `<button class="it${other.has(h.date) ? ' sh' : lws.has(h.date) ? ' lw' : ''}${pin && pin.cc === cc && pin.date === h.date ? ' pin' : ''}" ${pinBtn(cc, h)}>
          <div class="d">${fmt(h.date)}${h.date === t ? ' · today' : h.date > t ? ' · in ' + until(h.date) + 'd' : ''}</div><div class="n">${esc(h.localName)}</div>
          <div>${other.has(h.date) ? '<span class="tag">shared</span>' : ''}${lws.has(h.date) ? '<span class="tag">long wknd</span>' : ''}${!h.global ? '<span class="tag">regional</span>' : ''}</div></button>`).join('');
      return `<div class="col"><div class="ch">${cc} · ${s.hol.length}</div>${body}</div>`;
    };
    const shared = [...sa].filter(d => sb.has(d)).length;
    return hero() + `<div class="chips">${FILTERS.map(([k, l]) => `<button class="chip${k === filter ? ' on' : ''}" data-f="${k}">${l}</button>`).join('')}<button class="chip" data-sort="1" style="margin-left:auto">Sort: ${sort}</button></div>`
      + (shared && !S.A.err && !S.B.err ? `<div class="msg" style="padding:0 0 6px;color:${C.accent}">${shared} shared holiday${shared > 1 ? 's' : ''} this year</div>` : '')
      + `<div class="cols">${col('A', ccA, sb, lwSet(S.A.lw))}${col('B', ccB, sa, lwSet(S.B.lw))}</div><div class="msg" style="opacity:.5;padding:6px">Tap a holiday to pin its countdown</div>`;
  }
  function yearView() {
    const mapA = new Map(S.A.hol.map(h => [h.date, h])), mapB = new Map(S.B.hol.map(h => [h.date, h]));
    const lA = lwSet(S.A.lw), lB = lwSet(S.B.lw), t = todayS();
    let out = `<div class="leg"><span><i style="background:${C.accent}66"></i>${ccA}</span><span><i style="background:${B_COL}66"></i>${ccB}</span><span><i style="background:${AMB}88"></i>both</span><span><i style="background:${C.accent}22"></i>long wknd</span></div><div class="mg">`;
    for (let m = 0; m < 12; m++) {
      out += `<div><div style="font-size:11px;font-weight:700;opacity:.8;margin-bottom:2px">${MON[m]}</div><div class="dg">` + 'SMTWTFS'.split('').map(x => `<div class="dc" style="opacity:.4">${x}</div>`).join('');
      out += '<div></div>'.repeat(new Date(Date.UTC(year, m, 1)).getUTCDay());
      for (let d = 1, n = new Date(Date.UTC(year, m + 1, 0)).getUTCDate(); d <= n; d++) {
        const s = `${year}-${pad(m + 1)}-${pad(d)}`, a = mapA.get(s), b = mapB.get(s), w = [0, 6].includes(dow(s));
        const bg = a && b ? AMB + '88' : a ? C.accent + '66' : b ? B_COL + '66' : lA.has(s) || lB.has(s) ? C.accent + '22' : 'transparent';
        const h = a || b, cc = a ? ccA : ccB, tip = [a && ccA + ': ' + a.localName, b && ccB + ': ' + b.localName].filter(Boolean).join('\n');
        out += `<button class="dc${h ? ' h' : ''}${s === t ? ' t' : ''}${pin && pin.date === s ? ' p' : ''}${w && !h ? ' w' : ''}" style="background:${bg};${h ? '' : 'cursor:default'}" title="${esc(tip)}" ${h ? pinBtn(cc, h) : ''}>${d}</button>`;
      }
      out += '</div></div>';
    }
    return out + '</div>' + (S.A.err || S.B.err ? `<div class="msg">&#9888; ${esc(S.A.err || S.B.err)} — the other country is still shown.</div>` : '');
  }
  function plans(hol) {
    const hs = new Set(hol.map(h => h.date)), nm = {}; hol.forEach(h => { nm[h.date] = h.localName; });
    const days = []; for (let d = `${year}-01-01`; d <= `${year}-12-31`; d = addDays(d, 1)) days.push(d);
    const free = d => [0, 6].includes(dow(d)) || hs.has(d);
    const all = [];
    for (let i = 0; i < days.length; i++) {
      if (!free(days[i])) continue;
      let j = i, used = 0, end = i;
      while (j + 1 < days.length) {
        if (free(days[j + 1])) { j++; end = j; } else if (used < vac) { used++; j++; } else break;
      }
      const win = days.slice(i, end + 1);
      if (win.length < 3 || !win.some(d => hs.has(d))) continue;
      all.push({ win, used: win.filter(d => !free(d)).length, names: [...new Set(win.filter(d => hs.has(d)).map(d => nm[d]))] });
    }
    all.sort((a, b) => bsort === 'value' ? (b.win.length / (b.used || .5)) - (a.win.length / (a.used || .5)) || b.win.length - a.win.length : b.win.length - a.win.length || a.used - b.used);
    const out = [];
    for (const p of all) { if (!out.some(q => !(p.win[p.win.length - 1] < q.win[0] || p.win[0] > q.win[q.win.length - 1]))) out.push(p); if (out.length >= 3) break; }
    return out;
  }
  function strip(p, hs) {
    const n = p.win.length, w = 300 / Math.max(n, 12), h = 16;
    return `<svg viewBox="0 0 300 ${h + 12}" width="100%" role="img" aria-label="${n} consecutive days off">` + p.win.map((d, i) => {
      const hol = hs.has(d), we = [0, 6].includes(dow(d)), c = hol ? C.accent : we ? GRID : AMB;
      return `<rect x="${i * w + .5}" y="0" width="${w - 1}" height="${h}" rx="2" fill="${c}"/>${n <= 16 ? `<text x="${i * w + w / 2}" y="${h + 9}" font-size="7" text-anchor="middle" fill="${C.text}" opacity=".6">${+d.slice(8)}</text>` : ''}`;
    }).join('') + '</svg>';
  }
  function bridgeView() {
    let out = `<div class="chips" style="align-items:center"><span class="lbl">Vacation days</span><button class="sb" data-v="-1">&minus;</button><b>${vac}</b><button class="sb" data-v="1">+</button><button class="chip" data-bs="1" style="margin-left:auto">Rank: ${bsort === 'value' ? 'best value' : 'longest'}</button></div>
      <div class="leg"><span><i style="background:${C.accent}"></i>holiday</span><span><i style="background:${GRID}"></i>weekend</span><span><i style="background:${AMB}"></i>your leave</span></div>`;
    [['A', ccA], ['B', ccB]].forEach(([k, cc]) => {
      out += `<h4>${cc} — best breaks with ${vac} day${vac > 1 ? 's' : ''}</h4>`;
      const s = S[k];
      if (s.err) { out += `<div class="msg">&#9888; ${esc(s.err)}</div>`; return; }
      const ps = plans(s.hol), hs = new Set(s.hol.map(h => h.date));
      if (!ps.length) { out += `<div class="msg">No bridge found${s.hol.length ? '' : ' — no holiday data'}.</div>`; return; }
      ps.forEach(p => {
        out += `<div class="plan"><div><b style="font-size:18px;color:${AMB}">${p.win.length} days off</b> <span style="opacity:.7;font-size:11px">for ${p.used} leave day${p.used === 1 ? '' : 's'}${p.used ? ' · ' + (p.win.length / p.used).toFixed(1) + '&times;' : ''}</span></div>
          <div style="font-size:11px;margin:2px 0 4px">${fmt(p.win[0])} &rarr; ${fmt(p.win[p.win.length - 1])}</div>${strip(p, hs)}<div style="font-size:10px;opacity:.65">${p.names.map(esc).join(' · ')}</div></div>`;
      });
    });
    return out;
  }
  function statsView() {
    const bars = (title, labels, a, b) => {
      const max = Math.max(1, ...a, ...b), W = 340, H = 90, g = W / labels.length, bw = g / 2 - 2;
      return `<h4>${title}</h4><svg viewBox="0 0 ${W} ${H + 14}" width="100%" role="img" aria-label="${title}">` + labels.map((l, i) => {
        const ha = a[i] / max * H, hb = b[i] / max * H;
        return `<rect x="${i * g + 1}" y="${H - ha}" width="${bw}" height="${ha}" fill="${C.accent}" rx="1"><title>${ccA} ${l}: ${a[i]}</title></rect><rect x="${i * g + bw + 3}" y="${H - hb}" width="${bw}" height="${hb}" fill="${B_COL}" rx="1"><title>${ccB} ${l}: ${b[i]}</title></rect>`
          + `<text x="${i * g + g / 2}" y="${H + 11}" font-size="8" text-anchor="middle" fill="${C.text}" opacity=".6">${l}</text>`;
      }).join('') + `</svg>`;
    };
    const cnt = (hol, f, n) => { const r = Array(n).fill(0); hol.forEach(h => { r[f(h.date)]++; }); return r; };
    const kp = (k, cc, c) => `<div class="card"><div class="lbl">${cc}</div><b style="color:${c}">${S[k].err ? '—' : S[k].hol.length}</b><span style="font-size:10px;opacity:.65">${S[k].err ? 'unavailable' : S[k].hol.filter(h => [0, 6].includes(dow(h.date))).length + ' on weekends'}</span></div>`;
    const shared = S.A.hol.filter(h => S.B.hol.some(x => x.date === h.date)).length;
    return `<div class="kpi">${kp('A', ccA, C.accent)}${kp('B', ccB, B_COL)}<div class="card"><div class="lbl">Shared dates</div><b>${shared}</b></div></div>`
      + bars('Holidays per month', MON, cnt(S.A.hol, d => +d.slice(5, 7) - 1, 12), cnt(S.B.hol, d => +d.slice(5, 7) - 1, 12))
      + bars('Holidays by weekday', DOWN3, cnt(S.A.hol, dow, 7), cnt(S.B.hol, dow, 7))
      + `<div class="leg" style="margin-top:4px"><span><i style="background:${C.accent}"></i>${ccA}</span><span><i style="background:${B_COL}"></i>${ccB}</span></div>`
      + (S.A.err || S.B.err ? `<div class="msg">&#9888; ${esc(S.A.err || S.B.err)}</div>` : '');
  }

  function paintAge() {
    const el = $('age'); if (!el) return;
    const bad = S.A.err || S.B.err, s = Math.round((Date.now() - fetchedAt) / 1000);
    el.style.color = bad ? (C.down || '#ef4444') : C.text;
    el.textContent = busy ? 'loading…' : !fetchedAt ? (bad ? 'offline' : '') : (bad ? 'PARTIAL · ' : 'synced ') + (s < 60 ? s + 's' : s < 3600 ? Math.round(s / 60) + 'm' : Math.round(s / 3600) + 'h') + ' ago';
  }
  function paint() {
    $('tabs').innerHTML = TABS.map(([k, l]) => `<button class="tab${k === tab ? ' on' : ''}" data-t="${k}">${l}</button>`).join('');
    const m = $('main'), top = m.scrollTop;
    m.innerHTML = tab === 'list' ? listView() : tab === 'year' ? yearView() : tab === 'bridge' ? bridgeView() : statsView();
    m.scrollTop = top; paintAge();
  }

  // ---- interaction ----
  ctx.mount.addEventListener('click', e => {
    const t = e.target.closest('[data-t],[data-f],[data-sort],[data-pin],[data-v],[data-bs]');
    if (!t) return;
    const d = t.dataset;
    if (d.t) { tab = d.t; save({ tab }); }
    else if (d.f) { filter = d.f; save({ filter }); }
    else if (d.sort) { sort = sort === 'date' ? 'name' : 'date'; save({ sort }); }
    else if (d.bs) { bsort = bsort === 'long' ? 'value' : 'long'; save({ bsort }); }
    else if (d.v) { vac = Math.min(14, Math.max(1, vac + +d.v)); save({ vacDays: vac }); }
    else if (d.pin) {
      const [cc, date, ...nm] = d.pin.split('|'), name = nm.join('|');
      pin = pin && pin.cc === cc && pin.date === date ? null : { cc, date, name };
      save({ pin });
      if (pin) ctx.emit('holiday', { country: cc, date, name, daysUntil: until(date) });
    }
    paint();
  });
  const setCc = (k, v, quiet) => {
    v = v.trim().toUpperCase();
    if (!okCc(v) || (k === 'A' ? v === ccA : v === ccB)) return;
    if (k === 'A') { ccA = v; save({ ccA }); if (!quiet) ctx.emit('country', v); } else { ccB = v; save({ ccB }); }
    load();
  };
  [['a', 'A'], ['b', 'B']].forEach(([id, k]) => {
    let t; const inp = $(id);
    inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => setCc(k, inp.value), 600); });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(t); setCc(k, inp.value); } });
    ctx.onCleanup(() => clearTimeout(t));
  });
  const yr = n => { year += n; $('yl').textContent = year; save({ year }); load(); };
  $('yp').onclick = () => yr(-1); $('yn').onclick = () => yr(1); $('rf').onclick = () => load();
  if (typeof ctx.on === 'function') {
    const off = ctx.on('country', c => { const v = String(c || '').toUpperCase().slice(0, 2); if (okCc(v) && v !== ccA) { $('a').value = v; setCc('A', v, true); } });
    if (typeof off === 'function') ctx.onCleanup(off);
  }
  const tick = setInterval(() => {
    const age = Date.now() - fetchedAt, bad = S.A.err || S.B.err;
    if (!busy && (age > 30 * 60e3 || (bad && age > 60e3))) load(); else { paintAge(); if (tab === 'list') { const m = $('main'), h = m.querySelector('.hero'); if (h) h.outerHTML = hero(); } }
  }, 30000);
  ctx.onCleanup(() => clearInterval(tick));

  paint();
  await load();
}
