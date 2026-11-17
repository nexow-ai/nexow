// Notes board: sticky notes with tags, pins, due dates, search, sorting,
// a compact list view and a stats view (activity heatmap, colour donut, tags).
export async function render(ctx) {
  const COLORS = [
    { id: 'yellow', bg: '#FFF9C4', border: '#F9E84E', label: 'Yellow' },
    { id: 'pink', bg: '#FCE4EC', border: '#F48FB1', label: 'Pink' },
    { id: 'blue', bg: '#E3F2FD', border: '#90CAF9', label: 'Blue' },
    { id: 'green', bg: '#E8F5E9', border: '#A5D6A7', label: 'Green' },
    { id: 'orange', bg: '#FFF3E0', border: '#FFCC80', label: 'Orange' },
    { id: 'purple', bg: '#F3E5F5', border: '#CE93D8', label: 'Purple' },
  ];
  const colorMap = Object.fromEntries(COLORS.map(c => [c.id, c]));
  const SORTS = { created: 'Oldest first', newest: 'Newest first', updated: 'Recently edited', due: 'Due date', color: 'Colour', alpha: 'A to Z' };
  const T = ctx.theme.colors, dark = ctx.theme.dark;
  const emit = (n, p) => { try { if (typeof ctx.emit === 'function') ctx.emit(n, p); } catch (e) {} };
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const day = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const today = () => day(Date.now());

  // ── prefs (ctx.state) ────────────────────────────────────────────────────
  const S0 = ctx.state || {};
  const pref = {
    view: ['board', 'list', 'stats'].includes(S0.view) ? S0.view : 'board',
    sort: SORTS[S0.sort] ? S0.sort : 'created',
    tag: typeof S0.tag === 'string' ? S0.tag : '',
    search: typeof S0.search === 'string' ? S0.search : '',
    color: colorMap[S0.color] ? S0.color : 'yellow',
    overdueOnly: !!S0.overdueOnly,
    showDone: S0.showDone !== false,
  };
  const savePref = (p) => { Object.assign(pref, p); try { ctx.setState(p); } catch (e) {} };

  // ── styles ───────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    .nb{display:flex;flex-direction:column;height:100%;font-family:system-ui,sans-serif;background:${dark ? '#1a1a2e' : '#f0eff5'};color:${T.text};overflow:hidden;font-size:13px}
    .nb *{box-sizing:border-box}.nb button{font:inherit;cursor:pointer}
    .nb-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 12px;background:${dark ? '#12122a' : '#fff'};border-bottom:1px solid ${dark ? '#2a2a4a' : '#ddd'}}
    .nb-in{padding:6px 9px;border-radius:8px;border:1px solid ${dark ? '#3a3a5a' : '#ccc'};background:transparent;color:${T.text};outline:none;min-width:0}
    .nb-btn{padding:5px 11px;border-radius:8px;border:1px solid ${dark ? '#3a3a5a' : '#ccc'};background:transparent;color:${T.text};font-size:12px}
    .nb-btn.on{background:${T.accent};border-color:${T.accent};color:#fff}.nb-btn.pri{background:${T.accent};border-color:${T.accent};color:#fff;font-weight:600}
    .nb-btn:disabled{opacity:.5;cursor:default}
    .nb-badge{font-weight:700;background:${T.accent};color:#fff;border-radius:999px;padding:1px 9px}
    .nb-badge.od{background:#e53935}
    .nb-sw{width:18px;height:18px;border-radius:50%;cursor:pointer;border:3px solid transparent;flex-shrink:0}
    .nb-sw.sel{border-color:${dark ? '#fff' : '#333'}}
    .nb-chips{display:flex;gap:5px;flex-wrap:wrap;padding:6px 12px 0}
    .nb-chip{padding:2px 9px;border-radius:999px;border:1px solid ${dark ? '#3a3a5a' : '#ccc'};background:transparent;color:${T.text};font-size:11px}
    .nb-chip.on{background:${T.accent}33;border-color:${T.accent};color:${T.accent}}
    .nb-main{flex:1;overflow-y:auto;padding:12px}
    .nb-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px;align-content:start}
    .nb-h{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.55;margin:16px 0 8px;padding-bottom:5px;border-bottom:1px dashed ${dark ? '#333' : '#ddd'}}
    .nb-card{position:relative;border:2px solid;border-radius:10px;display:flex;flex-direction:column;min-height:120px;box-shadow:0 2px 8px rgba(0,0,0,${dark ? '.35' : '.1'})}
    .nb-card.done{opacity:.55;box-shadow:none}.nb-card.pin{box-shadow:0 0 0 2px ${T.accent}88,0 2px 8px rgba(0,0,0,.15)}
    .nb-ch{display:flex;align-items:center;gap:5px;padding:6px 8px;border-bottom:1px solid rgba(0,0,0,.08);color:#333}
    .nb-ta{flex:1;border:none;background:transparent;resize:none;padding:8px 10px;font:inherit;font-size:14px;line-height:1.5;color:#222;outline:none;min-height:70px;overflow:hidden}
    .nb-ta.dn{text-decoration:line-through;color:#888}
    .nb-ic{background:none;border:none;color:#666;padding:1px 4px;border-radius:4px;font-size:13px;line-height:1}.nb-ic:hover{background:rgba(0,0,0,.08)}
    .nb-ic.on{color:${T.accent}}
    .nb-sub{display:flex;gap:6px;align-items:center;padding:4px 8px 6px;font-size:11px;color:#555;flex-wrap:wrap}
    .nb-date{border:1px solid rgba(0,0,0,.2);border-radius:5px;background:rgba(255,255,255,.5);font-size:11px;padding:0 3px;color:#333}
    .nb-od{color:#c62828;font-weight:700}.nb-tg{color:#1565c0}
    .nb-cf{position:absolute;inset:0;border-radius:8px;background:rgba(0,0,0,.72);display:flex;flex-direction:column;gap:8px;align-items:center;justify-content:center;color:#fff;z-index:5}
    .nb-row{display:grid;grid-template-columns:22px 14px 1fr auto auto;gap:8px;align-items:center;padding:6px 8px;border-bottom:1px solid ${dark ? '#2a2a4a' : '#ddd'}}
    .nb-row input[type=text]{border:none;background:transparent;color:${T.text};font:inherit;outline:none;min-width:0;width:100%}
    .nb-msg{padding:40px 16px;text-align:center;opacity:.7;line-height:1.6}
    .nb-err{background:#e5393522;color:#e53935;border-radius:8px;padding:6px 10px;margin:8px 12px 0;display:flex;gap:8px;align-items:center}
    .nb-modal{position:absolute;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:20}
    .nb-box{background:${dark ? '#1e1e3a' : '#fff'};border-radius:10px;padding:14px;width:min(420px,92%);display:flex;flex-direction:column;gap:8px}
    .nb-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
    .nb-panel{background:${dark ? '#12122a' : '#fff'};border-radius:10px;padding:10px 12px}
    .nb-panel h4{margin:0 0 6px;font-size:12px;opacity:.7;font-weight:600}
  `;
  document.head.appendChild(style);
  ctx.mount.innerHTML = '';
  ctx.mount.style.position = 'relative';
  const root = document.createElement('div');
  root.className = 'nb';
  root.innerHTML = `
    <div class="nb-bar">
      <span class="nb-badge" data-open>0</span><span class="nb-dim" style="opacity:.7">open</span><span class="nb-badge od" data-od hidden></span>
      <input class="nb-in" data-quick placeholder="Quick note — add #tags, press Enter" aria-label="Quick note" style="flex:1;min-width:140px">
      <span data-sw style="display:flex;gap:4px"></span>
      <button class="nb-btn pri" data-add disabled>＋ Add note</button>
    </div>
    <div class="nb-bar" style="padding:6px 12px">
      <span data-views style="display:flex;gap:4px"></span>
      <input class="nb-in" data-search type="search" placeholder="Search notes…" aria-label="Search notes" style="flex:1;min-width:100px">
      <select class="nb-in" data-sort aria-label="Sort notes"></select>
      <button class="nb-btn" data-overdue title="Only overdue">⏰ Overdue</button>
      <button class="nb-btn" data-export title="Copy as text">⤓ Export</button>
    </div>
    <div class="nb-chips" data-tags></div>
    <div data-banner></div>
    <div class="nb-main" data-main></div>`;
  ctx.mount.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const mainEl = $('[data-main]'), quick = $('[data-quick]'), addBtn = $('[data-add]'), searchEl = $('[data-search]'), sortEl = $('[data-sort]'), bannerEl = $('[data-banner]');
  searchEl.value = pref.search;
  sortEl.innerHTML = Object.entries(SORTS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  sortEl.value = pref.sort;

  // ── state ────────────────────────────────────────────────────────────────
  let notes = [];
  let loaded = false;
  let confirmKey = null;
  let saveErrors = {};
  let exportText = null;

  const tagsOf = (n) => [...new Set((n.text.match(/(^|\s)#([\p{L}\p{N}_-]+)/gu) || []).map(t => t.trim().slice(1).toLowerCase()))];
  const isOverdue = (n) => !n.done && n.due && n.due < today();

  // ── persistence: same keys and schema as earlier versions, new fields additive ─
  function persist(n) {
    const { key, ...value } = n;
    const p = ctx.store.put(key, { ...value, schemaVersion: value.schemaVersion ?? 1 });
    Promise.resolve(p).then(() => { if (saveErrors[key]) { delete saveErrors[key]; paintBanner(); } }).catch(() => { saveErrors[key] = true; paintBanner(); });
  }
  function touch(n) { n.updatedAt = Date.now(); persist(n); announce(); }
  function announce() { paintCounts(); emit('notes', { open: notes.filter(n => !n.done).length, overdue: notes.filter(isOverdue).length, pinned: notes.filter(n => n.pinned && !n.done).length }); }

  // ── derived list ─────────────────────────────────────────────────────────
  function visible() {
    const q = pref.search.trim().toLowerCase();
    const a = notes.filter(n => {
      if (pref.tag && !tagsOf(n).includes(pref.tag)) return false;
      if (pref.overdueOnly && !isOverdue(n)) return false;
      if (q && !n.text.toLowerCase().includes(q)) return false;
      return true;
    });
    const cmp = {
      created: (x, y) => x.createdAt - y.createdAt, newest: (x, y) => y.createdAt - x.createdAt,
      updated: (x, y) => (y.updatedAt || y.createdAt) - (x.updatedAt || x.createdAt),
      due: (x, y) => (x.due || '9999') < (y.due || '9999') ? -1 : (x.due || '9999') > (y.due || '9999') ? 1 : x.createdAt - y.createdAt,
      color: (x, y) => COLORS.findIndex(c => c.id === x.color) - COLORS.findIndex(c => c.id === y.color) || x.createdAt - y.createdAt,
      alpha: (x, y) => x.text.localeCompare(y.text),
    }[pref.sort];
    return a.sort((x, y) => (+!!y.pinned - +!!x.pinned) || cmp(x, y));
  }

  // ── chrome ───────────────────────────────────────────────────────────────
  function paintCounts() {
    $('[data-open]').textContent = notes.filter(n => !n.done).length;
    const od = notes.filter(isOverdue).length, el = $('[data-od]');
    el.hidden = !od; el.textContent = od + ' overdue';
  }
  function paintChrome() {
    $('[data-sw]').innerHTML = COLORS.map(c => `<span class="nb-sw${c.id === pref.color ? ' sel' : ''}" data-color="${c.id}" title="${c.label}" role="button" aria-label="${c.label}" style="background:${c.bg};${c.id === pref.color ? '' : 'border-color:' + c.border}"></span>`).join('');
    $('[data-views]').innerHTML = [['board', '▦ Board'], ['list', '☰ List'], ['stats', '◔ Stats']].map(([k, l]) => `<button class="nb-btn${pref.view === k ? ' on' : ''}" data-view="${k}">${l}</button>`).join('');
    $('[data-overdue]').classList.toggle('on', pref.overdueOnly);
    const counts = new Map();
    for (const n of notes) for (const t of tagsOf(n)) counts.set(t, (counts.get(t) || 0) + 1);
    $('[data-tags]').innerHTML = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([t, c]) => `<button class="nb-chip${pref.tag === t ? ' on' : ''}" data-tag="${esc(t)}">#${esc(t)} ${c}</button>`).join('');
    paintCounts();
  }
  function paintBanner() {
    const n = Object.keys(saveErrors).length;
    bannerEl.innerHTML = n ? `<div class="nb-err" role="status">Could not save ${n} note${n > 1 ? 's' : ''}. Keep this open.<button class="nb-btn" data-retrysave>Retry</button></div>` : '';
  }

  // ── cards / rows ─────────────────────────────────────────────────────────
  function cardHtml(n) {
    const col = colorMap[n.color] || COLORS[0], od = isOverdue(n), tg = tagsOf(n);
    return `<div class="nb-card${n.done ? ' done' : ''}${n.pinned ? ' pin' : ''}" data-key="${esc(n.key)}" style="background:${col.bg};border-color:${col.border}">
      <div class="nb-ch"><input type="checkbox" data-done ${n.done ? 'checked' : ''} aria-label="Done" style="accent-color:${T.accent}">
        <span style="display:flex;gap:4px;flex:1">${COLORS.map(c => `<span data-setcolor="${c.id}" role="button" aria-label="${c.label}" title="${c.label}" style="width:12px;height:12px;border-radius:50%;cursor:pointer;background:${c.bg};border:2px solid ${c.id === n.color ? '#333' : c.border}"></span>`).join('')}</span>
        <button class="nb-ic${n.pinned ? ' on' : ''}" data-pin title="${n.pinned ? 'Unpin' : 'Pin to top'}" aria-pressed="${!!n.pinned}">📌</button>
        <button class="nb-ic" data-del title="Delete" aria-label="Delete">✕</button></div>
      <textarea class="nb-ta${n.done ? ' dn' : ''}" data-text placeholder="Type your note…" ${n.done ? 'readonly' : ''}>${esc(n.text)}</textarea>
      <div class="nb-sub"><input class="nb-date" type="date" data-due value="${esc(n.due || '')}" aria-label="Due date">${od ? '<span class="nb-od">overdue</span>' : n.due === today() && !n.done ? '<b>due today</b>' : ''}${tg.map(t => `<span class="nb-tg">#${esc(t)}</span>`).join(' ')}</div>
      ${confirmKey === n.key ? `<div class="nb-cf"><b>Delete this note?</b><span><button class="nb-btn" data-yes style="background:#e53935;border-color:#e53935;color:#fff">Delete</button> <button class="nb-btn" data-no>Keep</button></span></div>` : ''}</div>`;
  }
  function rowHtml(n) {
    const col = colorMap[n.color] || COLORS[0];
    return `<div class="nb-row" data-key="${esc(n.key)}"><input type="checkbox" data-done ${n.done ? 'checked' : ''} aria-label="Done" style="accent-color:${T.accent}">
      <span style="width:12px;height:12px;border-radius:50%;background:${col.bg};border:2px solid ${col.border}"></span>
      <input type="text" data-text value="${esc(n.text)}" placeholder="Empty note" style="${n.done ? 'text-decoration:line-through;opacity:.5' : ''}">
      <span style="font-size:11px;${isOverdue(n) ? 'color:#e53935;font-weight:700' : 'opacity:.6'}">${n.due ? esc(n.due) : ''}</span>
      <span><button class="nb-ic${n.pinned ? ' on' : ''}" data-pin style="color:${T.text}">📌</button><button class="nb-ic" data-del style="color:${T.text}" aria-label="Delete">✕</button></span></div>`;
  }

  // ── stats: activity heatmap, colour donut, tag bars ─────────────────────
  function statsHtml() {
    const WEEKS = 20, per = new Map();
    const bump = (ms) => { if (ms) per.set(day(ms), (per.get(day(ms)) || 0) + 1); };
    notes.forEach(n => { bump(n.createdAt); bump(n.doneAt); bump(n.updatedAt && n.updatedAt > n.createdAt ? n.updatedAt : 0); });
    const end = new Date(); end.setHours(12, 0, 0, 0);
    const start = new Date(end.getTime() - ((WEEKS - 1) * 7 + end.getDay()) * 864e5);
    const cell = 12, gap = 3, W = WEEKS * (cell + gap) + 24, H = 7 * (cell + gap) + 16;
    const mx = Math.max(1, ...per.values());
    let cells = '';
    for (let i = 0; i < WEEKS * 7; i++) {
      const d = new Date(start.getTime() + i * 864e5); if (d > end) break; const k = day(d.getTime()), v = per.get(k) || 0, w = Math.floor(i / 7), r = d.getDay();
      cells += `<rect x="${24 + w * (cell + gap)}" y="${14 + r * (cell + gap)}" width="${cell}" height="${cell}" rx="2" fill="${v ? T.accent : (dark ? '#ffffff14' : '#00000012')}" opacity="${v ? (0.3 + 0.7 * v / mx).toFixed(2) : 1}"><title>${k}: ${v} change${v === 1 ? '' : 's'}</title></rect>`;
    }
    const dl = ['', 'Mon', '', 'Wed', '', 'Fri', ''].map((t, r) => t ? `<text x="0" y="${14 + r * (cell + gap) + 10}" font-size="9" fill="${T.text}" opacity=".6">${t}</text>` : '').join('');
    const byColor = COLORS.map(c => ({ c, n: notes.filter(x => x.color === c.id).length })).filter(x => x.n);
    const total = notes.length || 1;
    let ang = -Math.PI / 2;
    const arcs = byColor.map(({ c, n }) => {
      const a2 = ang + (n / total) * Math.PI * 2 - 0.0001, large = a2 - ang > Math.PI ? 1 : 0, R = 46, r = 28;
      const p = (a, rad) => `${(60 + rad * Math.cos(a)).toFixed(2)},${(60 + rad * Math.sin(a)).toFixed(2)}`;
      const d = n === notes.length ? `M60,${60 - R}A${R},${R} 0 1 1 59.99,${60 - R}L59.99,${60 - r}A${r},${r} 0 1 0 60,${60 - r}Z` : `M${p(ang, R)}A${R},${R} 0 ${large} 1 ${p(a2, R)}L${p(a2, r)}A${r},${r} 0 ${large} 0 ${p(ang, r)}Z`;
      ang += (n / total) * Math.PI * 2;
      return `<path d="${d}" fill="${c.border}"><title>${c.label}: ${n}</title></path>`;
    }).join('');
    const done = notes.filter(n => n.done).length, tagCount = new Map();
    notes.forEach(n => tagsOf(n).forEach(t => tagCount.set(t, (tagCount.get(t) || 0) + 1)));
    const tagRows = [...tagCount].sort((a, b) => b[1] - a[1]).slice(0, 6), tmax = tagRows[0] ? tagRows[0][1] : 1;
    const doneDays = new Set(notes.filter(n => n.doneAt).map(n => day(n.doneAt)));
    let streak = 0; for (let i = 0; i < 365; i++) { if (doneDays.has(day(Date.now() - i * 864e5))) streak++; else if (i > 0) break; }
    return `<div class="nb-stats">
      <div class="nb-panel" style="grid-column:1/-1"><h4>Activity, last ${WEEKS} weeks (notes added, edited, completed)</h4><svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W * 1.6}px" role="img" aria-label="Activity heatmap">${dl}${cells}</svg></div>
      <div class="nb-panel"><h4>By colour</h4><div style="display:flex;gap:12px;align-items:center"><svg viewBox="0 0 120 120" width="110" height="110" role="img" aria-label="Notes by colour">${arcs}<text x="60" y="58" text-anchor="middle" font-size="18" font-weight="700" fill="${T.text}">${notes.length}</text><text x="60" y="72" text-anchor="middle" font-size="9" fill="${T.text}" opacity=".6">notes</text></svg>
        <div style="font-size:11px;line-height:1.7">${byColor.map(({ c, n }) => `<div><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${c.border};margin-right:5px"></span>${c.label} ${n}</div>`).join('')}</div></div></div>
      <div class="nb-panel"><h4>Progress</h4><div style="font-size:22px;font-weight:700">${done}/${notes.length} <span style="font-size:12px;opacity:.6">done</span></div>
        <div style="height:6px;border-radius:3px;background:${dark ? '#ffffff22' : '#0000001a'};margin:6px 0"><div style="height:100%;width:${notes.length ? done / notes.length * 100 : 0}%;background:${T.accent};border-radius:3px"></div></div>
        <div style="font-size:12px;opacity:.75">${notes.filter(isOverdue).length} overdue · ${notes.filter(n => n.pinned && !n.done).length} pinned · ${streak ? streak + '-day completion streak' : 'no completion streak yet'}</div></div>
      <div class="nb-panel"><h4>Top tags</h4>${tagRows.length ? tagRows.map(([t, c]) => `<div data-tag="${esc(t)}" style="display:flex;gap:6px;align-items:center;font-size:11px;margin:3px 0;cursor:pointer"><span style="width:70px;overflow:hidden;text-overflow:ellipsis">#${esc(t)}</span><span style="height:8px;border-radius:4px;background:${T.accent};width:${c / tmax * 100}px;max-width:60%"></span>${c}</div>`).join('') : '<div style="font-size:12px;opacity:.6">Write #tags in a note to group it.</div>'}</div></div>`;
  }

  // ── main paint ───────────────────────────────────────────────────────────
  function paintMain(keepScroll = true) {
    const top = mainEl.scrollTop;
    if (!loaded) return;
    let html;
    if (!notes.length) html = '<div class="nb-msg"><div style="font-size:42px">🗒️</div><b>No notes yet</b><br>Type a note above and press Enter, or pick a colour and press <b>＋ Add note</b>.<br>Use <b>#tags</b> to group them.</div>';
    else if (pref.view === 'stats') html = statsHtml();
    else {
      const list = visible(), open = list.filter(n => !n.done), done = list.filter(n => n.done);
      if (!list.length) html = '<div class="nb-msg">No notes match this search or filter.<br><button class="nb-btn" data-clear>Clear filters</button></div>';
      else if (pref.view === 'list') html = `<div>${open.map(rowHtml).join('')}</div>${done.length ? `<div class="nb-h">✓ Done (${done.length})</div>${done.map(rowHtml).join('')}` : ''}`;
      else html = `${open.length ? `<div class="nb-grid">${open.map(cardHtml).join('')}</div>` : '<div class="nb-msg">Nothing open. Nice.</div>'}${done.length ? `<div class="nb-h">✓ Done (${done.length}) <button class="nb-btn" data-togdone style="margin-left:6px">${pref.showDone ? 'Hide' : 'Show'}</button></div>${pref.showDone ? `<div class="nb-grid">${done.map(cardHtml).join('')}</div>` : ''}` : ''}`;
    }
    mainEl.innerHTML = html;
    if (keepScroll) mainEl.scrollTop = top;
    mainEl.querySelectorAll('textarea').forEach(autosize);
    if (exportText !== null) showExport();
  }
  function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.max(70, ta.scrollHeight) + 'px'; }
  function paintAll() { paintChrome(); paintBanner(); paintMain(); }

  // ── actions ──────────────────────────────────────────────────────────────
  async function addNote(text) {
    if (!loaded) return;
    const id = crypto.randomUUID(), key = 'note:' + id, now = Date.now();
    const note = { key, id, text: text || '', color: pref.color, done: false, createdAt: now, updatedAt: now, schemaVersion: 1 };
    try { const { key: _k, ...v } = note; await ctx.store.put(key, v); } catch (e) { saveErrors[key] = true; paintBanner(); }
    notes.push(note);
    announce(); paintChrome(); paintMain();
    if (!text) requestAnimationFrame(() => { const card = [...mainEl.querySelectorAll('[data-key]')].find(c => c.dataset.key === key); const ta = card && card.querySelector('textarea'); if (ta) { ta.focus(); card.scrollIntoView && card.scrollIntoView({ block: 'nearest' }); } });
  }
  function showExport() {
    const old = root.querySelector('.nb-modal'); if (old) old.remove();
    const m = document.createElement('div');
    m.className = 'nb-modal';
    m.innerHTML = `<div class="nb-box"><b>Export</b><textarea data-exp readonly style="width:100%;height:220px;background:transparent;color:${T.text};border:1px solid ${dark ? '#3a3a5a' : '#ccc'};border-radius:6px;padding:6px;font:12px monospace">${esc(exportText)}</textarea><div style="display:flex;gap:8px;justify-content:flex-end"><button class="nb-btn" data-copy>Copy</button><button class="nb-btn pri" data-closeexp>Close</button></div></div>`;
    root.appendChild(m);
    const ta = m.querySelector('[data-exp]'); ta.focus(); ta.select();
  }

  // ── events ───────────────────────────────────────────────────────────────
  const noteOf = (el) => { const c = el.closest('[data-key]'); return c ? notes.find(n => n.key === c.dataset.key) : null; };
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-color],[data-view],[data-tag],[data-pin],[data-del],[data-yes],[data-no],[data-setcolor],[data-add],[data-overdue],[data-export],[data-clear],[data-togdone],[data-retrysave],[data-copy],[data-closeexp]');
    if (!t) return;
    const d = t.dataset, n = noteOf(t);
    if (d.add !== undefined) { const v = quick.value.trim(); quick.value = ''; return addNote(v); }
    if (d.color && !n) { savePref({ color: d.color }); return paintChrome(); }
    if (d.view) { savePref({ view: d.view }); paintChrome(); return paintMain(false); }
    if (d.tag !== undefined) { savePref({ tag: pref.tag === d.tag ? '' : d.tag, view: pref.view === 'stats' ? 'board' : pref.view }); paintChrome(); return paintMain(false); }
    if (d.overdue !== undefined) { savePref({ overdueOnly: !pref.overdueOnly }); paintChrome(); return paintMain(false); }
    if (d.clear !== undefined) { savePref({ tag: '', search: '', overdueOnly: false }); searchEl.value = ''; paintChrome(); return paintMain(false); }
    if (d.togdone !== undefined) { savePref({ showDone: !pref.showDone }); return paintMain(); }
    if (d.retrysave !== undefined) { Object.keys(saveErrors).forEach(k => { const x = notes.find(q => q.key === k); if (x) persist(x); }); return; }
    if (d.export !== undefined) { exportText = notes.map(x => `- [${x.done ? 'x' : ' '}] ${x.text.replace(/\n+/g, ' ')}${x.due ? ' (due ' + x.due + ')' : ''}`).join('\n') || '(no notes)'; return showExport(); }
    if (d.copy !== undefined) { const ta = root.querySelector('[data-exp]'); try { await navigator.clipboard.writeText(exportText); t.textContent = 'Copied'; } catch (err) { ta.focus(); ta.select(); t.textContent = 'Press Ctrl+C'; } return; }
    if (d.closeexp !== undefined) { exportText = null; const m = root.querySelector('.nb-modal'); if (m) m.remove(); return; }
    if (!n) return;
    if (d.pin !== undefined) { n.pinned = !n.pinned; touch(n); return paintMain(); }
    if (d.del !== undefined) { confirmKey = n.key; return paintMain(); }
    if (d.no !== undefined) { confirmKey = null; return paintMain(); }
    if (d.yes !== undefined) {
      try { await ctx.store.delete(n.key); notes = notes.filter(x => x.key !== n.key); delete saveErrors[n.key]; confirmKey = null; announce(); paintChrome(); paintBanner(); paintMain(); }
      catch (err) { saveErrors[n.key] = true; confirmKey = null; paintBanner(); paintMain(); }
      return;
    }
    if (d.setcolor) { n.color = d.setcolor; touch(n); paintChrome(); return paintMain(); }
  });
  root.addEventListener('change', (e) => {
    const n = noteOf(e.target); if (!n) return;
    if (e.target.matches('[data-done]')) { n.done = e.target.checked; n.doneAt = n.done ? Date.now() : undefined; touch(n); paintChrome(); paintMain(); }
    else if (e.target.matches('[data-due]')) { n.due = e.target.value || undefined; touch(n); paintChrome(); paintMain(); }
  });
  let tagT = 0;
  root.addEventListener('input', (e) => {
    if (e.target.matches('[data-text]')) {
      const n = noteOf(e.target); if (!n) return;
      n.text = e.target.value; if (e.target.tagName === 'TEXTAREA') autosize(e.target);
      touch(n);                                   // saved on every keystroke, no blur needed
      clearTimeout(tagT); tagT = setTimeout(paintChrome, 400);
    }
  });
  quick.addEventListener('keydown', (e) => { if (e.key === 'Enter' && quick.value.trim()) { e.preventDefault(); const v = quick.value.trim(); quick.value = ''; addNote(v); } });
  let st = 0;
  searchEl.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => { savePref({ search: searchEl.value }); paintMain(false); }, 180); });
  sortEl.addEventListener('change', () => { savePref({ sort: sortEl.value }); paintMain(false); });

  // ── load: a failed read is an error state, never an empty board ─────────
  async function load() {
    mainEl.innerHTML = '<div class="nb-msg">Loading your notes…</div>';
    try {
      const items = await ctx.store.list();
      notes = items.filter(i => i && i.key && i.key.startsWith('note:')).map(i => ({
        ...i.value, key: i.key, id: i.value.id || i.key.slice(5), text: String(i.value.text || ''),
        color: colorMap[i.value.color] ? i.value.color : COLORS[0].id, done: !!i.value.done, createdAt: i.value.createdAt || 0,
      }));
      loaded = true; addBtn.disabled = false;
      announce(); paintAll();
    } catch (e) {
      mainEl.innerHTML = `<div class="nb-msg">Could not load your notes (${esc(e && e.message || 'storage unavailable')}). They have not been touched.<br><button class="nb-btn pri" data-reload style="margin-top:10px">Retry</button></div>`;
      const b = mainEl.querySelector('[data-reload]'); if (b) b.addEventListener('click', load);
    }
  }
  paintChrome();
  await load();
  try { const off = ctx.on && ctx.on('symbol', (p) => { const q = String((p && (p.symbol || p.query || p.title)) || p || '').trim(); if (q && quick) quick.value = q; }); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {}
  const mid = setInterval(() => { if (loaded && notes.some(n => n.due)) { paintCounts(); } }, 60000);
  ctx.onCleanup(() => { clearInterval(mid); clearTimeout(st); clearTimeout(tagT); style.remove(); });
}
