// Random public-domain artwork (Art Institute of Chicago + Met) with "more like this" and a saved gallery in ctx.store.
export async function render(ctx) {
  const c = ctx.theme.colors;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  const rnd = n => Math.floor(Math.random() * n);
  const pick = a => a[rnd(a.length)];
  const AIC = 'Art Institute of Chicago', MET = 'The Metropolitan Museum of Art';
  const F = 'id,title,artist_display,date_display,image_id,thumbnail,department_title,style_title,is_public_domain';
  const MS = 'https://collectionapi.metmuseum.org/public/collection/v1.1/search?hasImages=true&isPublicDomain=true';
  let art = ctx.state.art || null, msg = '', busy = false, view = ctx.state.view === 'gallery' ? 'gallery' : 'art';
  let saved = [], storeErr = '', storeReady = false, metTotal = 0;
  const keyOf = a => `art:${a.src}:${a.id}`;
  const isSaved = a => !!a && saved.some(s => s.key === keyOf(a));

  ctx.mount.innerHTML = `<div style="padding:16px;color:${c.text};font:14px system-ui">Loading artwork…</div>`;

  const get = async url => {
    const r = await ctx.data.http({ url, cacheSeconds: 0 });
    if (r.status !== 200) throw new Error('API returned ' + r.status);
    return r.data;
  };
  const fromAic = d => ({ src: 'aic', id: d.id, title: d.title, artist: d.artist_display, year: d.date_display, museum: AIC,
    alt: d.thumbnail?.alt_text, img: `https://www.artic.edu/iiif/2/${d.image_id}/full/843,/0/default.jpg`,
    thumb: `https://www.artic.edu/iiif/2/${d.image_id}/full/400,/0/default.jpg`, dept: d.department_title, style: d.style_title });
  const fromMet = o => ({ src: 'met', id: o.objectID, title: o.title, artist: o.artistDisplayName, year: o.objectDate, museum: MET,
    alt: o.title, img: o.primaryImageSmall, thumb: o.primaryImageSmall, dept: o.department, style: o.classification,
    artistKey: o.artistDisplayName });

  async function aicRandom(extra, maxPage) {
    const page = 1 + rnd(maxPage);
    const d = await get(`https://api.artic.edu/api/v1/artworks/search?query[term][is_public_domain]=true${extra}&fields=${F}&limit=40&page=${page}`);
    const items = (d?.data || []).filter(x => x.image_id && x.is_public_domain !== false && !(art && x.id === art.id && art.src === 'aic'));
    return items.length ? fromAic(pick(items)) : null;
  }
  async function metRandom(q) {
    const base = `${MS}&q=${encodeURIComponent(q || '*')}&limit=100`;
    let total = q ? 0 : metTotal;
    if (!total) { total = (await get(base + '&offset=0'))?.total || 0; if (!q) metTotal = total; }
    if (!total) return null;
    const d = await get(base + '&offset=' + rnd(Math.max(1, total - 100)));
    const ids = (d?.objectIDs || []).slice().sort(() => Math.random() - .5).slice(0, 6);
    for (const id of ids) {
      try {
        const o = await get(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`);
        if (o?.isPublicDomain && o.primaryImageSmall && !(art && art.src === 'met' && art.id === o.objectID)) return fromMet(o);
      } catch (e) { /* skip silently */ }
    }
    return null;
  }
  async function find(like) {
    if (like && art) {
      if (art.src === 'aic') {
        const f = art.style ? ['style_title', art.style] : ['department_title', art.dept];
        if (f[1]) { const r = await aicRandom(`&query[term][${f[0]}]=${encodeURIComponent(f[1])}`, 3); if (r) return r; }
        return aicRandom('', 300);
      }
      const q = art.artistKey || art.style || art.dept;
      return (q && await metRandom(q)) || metRandom();
    }
    const order = Math.random() < .5 ? ['aic', 'met'] : ['met', 'aic'];
    for (const s of order) {
      try { const r = s === 'aic' ? await aicRandom('', 300) : await metRandom(); if (r) return r; } catch (e) { if (s === order[1]) throw e; }
    }
    throw new Error('No artwork found, try again');
  }
  async function load(like) {
    if (busy) return; busy = true; msg = ''; paint();
    try { art = await find(like); ctx.setState({ art }); }
    catch (e) { msg = e.message || 'Failed to load'; }
    busy = false; paint();
  }

  async function readSaved() {
    try {
      const rows = await ctx.store.list();
      saved = rows.filter(r => r.key.startsWith('art:') && r.value && r.value.title).map(r => ({ key: r.key, ...r.value }))
        .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
      storeErr = ''; storeReady = true;
    } catch (e) { storeErr = 'Could not read gallery: ' + (e.message || e); }
    paint();
  }
  async function toggleSave(a) {
    if (!a || !storeReady) return;
    const key = keyOf(a);
    try {
      if (isSaved(a)) { await ctx.store.delete(key); saved = saved.filter(s => s.key !== key); }
      else { const v = { schemaVersion: 1, ...a, savedAt: Date.now() }; await ctx.store.put(key, v); saved = [{ key, ...v }, ...saved]; }
      storeErr = '';
    } catch (e) { storeErr = 'Save failed: ' + (e.message || e); }
    paint();
  }

  const btn = (id, label, bg, extra = '') => `<button id="${id}" ${busy ? 'disabled' : ''} style="min-height:44px;flex:1 1 120px;border:0;border-radius:8px;background:${bg};color:#fff;font-size:14px;cursor:pointer;${extra}">${label}</button>`;
  const tab = (v, label) => `<button data-v="${v}" style="min-height:40px;padding:0 14px;border:0;border-radius:20px;cursor:pointer;font-size:14px;background:${view === v ? c.accent : 'transparent'};color:${view === v ? '#fff' : c.text}">${label}</button>`;

  function paint() {
    const head = `<div style="display:flex;gap:6px;margin-bottom:8px">${tab('art', 'Artwork')}${tab('gallery', `Gallery (${saved.length})`)}</div>`;
    const err = storeErr ? `<div style="color:${c.down};font-size:12px;margin:4px 0">${esc(storeErr)} <button id="rt" style="min-height:32px">Retry</button></div>` : '';
    let body;
    if (view === 'gallery') {
      body = saved.length ? `<div style="flex:1;min-height:0;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px;align-content:start">
        ${saved.map(s => `<div style="position:relative;border-radius:8px;overflow:hidden;background:${c.grid}33">
          <img data-open="${esc(s.key)}" loading="lazy" decoding="async" src="${ctx.image(s.thumb || s.img)}" alt="${esc(s.title)}" style="width:100%;aspect-ratio:1;object-fit:cover;display:block;cursor:pointer">
          <div style="padding:4px 6px;font-size:12px;overflow-wrap:anywhere"><b>${esc(s.title)}</b><br><span style="opacity:.7">${esc((s.artist || 'Unknown').split('\n')[0])}</span></div>
          <button data-rm="${esc(s.key)}" aria-label="Remove from gallery" style="position:absolute;top:2px;right:2px;min-width:36px;min-height:36px;border:0;border-radius:18px;background:#000a;color:#f55;font-size:18px;cursor:pointer">♥</button></div>`).join('')}</div>`
        : `<div style="flex:1;display:flex;align-items:center;opacity:.8">${storeReady ? 'No saved works yet. Tap the heart on an artwork.' : 'Loading gallery…'}</div>`;
    } else if (art) {
      const h = isSaved(art);
      body = `<div style="flex:1;min-height:120px;display:flex;justify-content:center;align-items:center;background:${c.grid}33;border-radius:8px;overflow:hidden;position:relative">
          <img src="${ctx.image(art.img)}" alt="${esc(art.alt || art.title)}" style="max-width:100%;max-height:100%;object-fit:contain">
          <button id="hr" aria-pressed="${h}" aria-label="${h ? 'Remove from gallery' : 'Save to gallery'}" ${storeReady ? '' : 'disabled'} style="position:absolute;top:6px;right:6px;min-width:44px;min-height:44px;border:0;border-radius:22px;background:#000a;color:${h ? '#ff4d6d' : '#fff'};font-size:22px;cursor:pointer">${h ? '♥' : '♡'}</button></div>
        <div style="margin-top:10px"><div style="font-size:17px;font-weight:600;overflow-wrap:anywhere">${esc(art.title)}</div>
          <div style="opacity:.85;overflow-wrap:anywhere">${esc((art.artist || 'Unknown artist').split('\n')[0])}</div>
          <div style="opacity:.7;font-size:13px">${esc(art.year || 'Date unknown')} · ${esc(art.museum)}${art.dept ? ' · ' + esc(art.dept) : ''}</div></div>
        ${msg ? `<div style="color:${c.down};font-size:12px;margin-top:4px">${esc(msg)} (showing last artwork)</div>` : ''}
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">${btn('mo', busy ? 'Loading…' : 'More like this', c.up || c.accent)}${btn('n', busy ? 'Loading…' : 'Random artwork', c.accent)}</div>`;
    } else {
      body = `<div style="flex:1;display:flex;align-items:center">${esc(msg || (busy ? 'Loading artwork…' : 'No artwork yet'))}</div>
        <div style="display:flex;gap:8px;margin-top:10px">${btn('n', 'Random artwork', c.accent)}</div>`;
    }
    ctx.mount.innerHTML = `<div style="height:100%;box-sizing:border-box;padding:12px;display:flex;flex-direction:column;color:${c.text};font:14px system-ui;overflow:auto">${head}${err}${body}</div>`;
    const q = s => ctx.mount.querySelector(s);
    ctx.mount.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { view = b.dataset.v; ctx.setState({ view }); paint(); });
    if (q('#n')) q('#n').onclick = () => load(false);
    if (q('#mo')) q('#mo').onclick = () => load(true);
    if (q('#hr')) q('#hr').onclick = () => toggleSave(art);
    if (q('#rt')) q('#rt').onclick = readSaved;
    ctx.mount.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { const s = saved.find(x => x.key === b.dataset.rm); if (s) toggleSave(s); });
    ctx.mount.querySelectorAll('[data-open]').forEach(i => i.onclick = () => {
      const s = saved.find(x => x.key === i.dataset.open);
      if (s) { art = s; view = 'art'; ctx.setState({ art: s, view }); paint(); }
    });
  }

  paint();
  readSaved();
  load(false);
}
