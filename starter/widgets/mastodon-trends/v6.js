export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const PRESETS = ['mastodon.social', 'fosstodon.org', 'hachyderm.io', 'mas.to', 'infosec.exchange', 'mstdn.social'];
  const st = ctx.state || {};
  let instances = Array.isArray(st.instances) && st.instances.length ? st.instances : (st.instance ? [st.instance] : ['mastodon.social']);
  let custom = Array.isArray(st.custom) ? st.custom : [];
  let saved = Array.isArray(st.saved) ? st.saved : [];
  let tab = ['tags', 'links', 'posts', 'saved'].includes(st.tab) ? st.tab : 'tags';
  let cloud = !!st.cloud;
  let drill = null;
  let seq = 0;
  const persist = () => ctx.setState({ instances, custom, saved, tab, cloud });

  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const fmt = n => (n = Number(n) || 0) >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
  const soft = dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)';
  const hover = dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.08)';
  const up = dark ? '#4ade80' : '#15803d', down = dark ? '#f87171' : '#b91c1c';
  const textOf = html => String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&[a-z]+;/gi, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const rel = iso => { const d = (Date.now() - new Date(iso).getTime()) / 1000; return !(d >= 0) ? '' : d < 3600 ? Math.round(d / 60) + 'm' : d < 86400 ? Math.round(d / 3600) + 'h' : Math.round(d / 86400) + 'd'; };
  const el = (tag, css, text) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
  const btn = (label, on, css) => { const b = el('button', `border:none;font-family:inherit;cursor:pointer;color:${colors.text};${css || ''}`, label); b.addEventListener('click', on); return b; };

  /* per-instance fetch: never throws, returns {ok, data} or {ok:false, why} */
  async function get(host, path) {
    try {
      const r = await ctx.data.http({ url: `https://${host}${path}`, cacheSeconds: 120 });
      if (r.status === 401 || r.status === 403 || r.status === 422) return { ok: false, why: 'trends need a login here' };
      if (r.status !== 200 || !Array.isArray(r.data)) return { ok: false, why: `HTTP ${r.status}` };
      return { ok: true, data: r.data };
    } catch (e) { return { ok: false, why: String((e && e.message) || e).slice(0, 80) }; }
  }
  const getAll = path => Promise.all(instances.map(async h => ({ host: h, ...(await get(h, path)) })));

  /* ── shell ── */
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;
  const top = el('div', 'padding:10px 12px 6px;flex-shrink:0;display:flex;flex-direction:column;gap:8px;');
  const chips = el('div', 'display:flex;gap:5px;flex-wrap:wrap;align-items:center;');
  const tabBar = el('div', `display:flex;gap:4px;align-items:center;flex-wrap:wrap;`);
  const status = el('div', 'padding:0 12px;display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;');
  const body = el('div', 'flex:1;overflow-y:auto;padding:8px 12px 12px;display:flex;flex-direction:column;gap:8px;');
  top.append(el('div', 'font-weight:700;font-size:15px;', '🐘 Fediverse trends'), chips, tabBar);
  ctx.mount.append(top, status, body);

  function drawChips() {
    chips.innerHTML = '';
    [...PRESETS, ...custom.filter(c => !PRESETS.includes(c))].forEach(h => {
      const on = instances.includes(h);
      chips.appendChild(btn(h, () => {
        instances = on ? instances.filter(x => x !== h) : [...instances, h];
        if (!instances.length) instances = [h];
        drill = null; persist(); drawChips(); load();
      }, `border-radius:12px;padding:2px 9px;font-size:11px;background:${on ? colors.accent : soft};${on ? 'color:#fff;' : ''}`));
    });
    const inp = el('input', `background:${soft};border:1px solid ${colors.grid};border-radius:12px;padding:2px 9px;font-size:11px;width:110px;color:${colors.text};font-family:inherit;outline:none;`);
    inp.placeholder = '+ instance';
    inp.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const v = inp.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*/, '');
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) return;
      if (!PRESETS.includes(v) && !custom.includes(v)) custom = [...custom, v];
      if (!instances.includes(v)) instances = [...instances, v];
      drill = null; persist(); drawChips(); load();
    });
    chips.appendChild(inp);
  }

  function drawTabs() {
    tabBar.innerHTML = '';
    [['tags', '# Tags'], ['links', '🔗 Links'], ['posts', '🔥 Posts'], ['saved', `★ Saved${saved.length ? ' ' + saved.length : ''}`]].forEach(([id, label]) => {
      const a = tab === id && !drill;
      tabBar.appendChild(btn(label, () => { tab = id; drill = null; persist(); drawTabs(); load(); },
        `border-radius:6px;padding:5px 11px;font-size:12px;font-weight:600;background:${a ? colors.accent : soft};${a ? 'color:#fff;' : ''}`));
    });
    if (tab === 'tags' && !drill) {
      const sp = el('span', 'flex:1;'); tabBar.appendChild(sp);
      tabBar.appendChild(btn(cloud ? '≣ List' : '☁ Cloud', () => { cloud = !cloud; persist(); drawTabs(); load(); }, `border-radius:6px;padding:5px 9px;font-size:11px;background:${soft};`));
    }
  }

  function drawStatus(results) {
    status.innerHTML = '';
    results.forEach(r => status.appendChild(el('span', `font-size:10px;padding:1px 7px;border-radius:9px;border:1px solid ${r.ok ? colors.grid : down};color:${r.ok ? colors.text : down};opacity:${r.ok ? .6 : 1};`,
      r.ok ? `● ${r.host}` : `✕ ${r.host}: ${r.why}`)));
  }
  const msg = (t, sub) => { const d = el('div', 'text-align:center;opacity:.65;padding:30px 12px;font-size:13px;line-height:1.5;', t); if (sub) d.appendChild(el('div', 'font-size:11px;opacity:.7;margin-top:4px;', sub)); return d; };
  const card = tag => el(tag, `display:block;text-decoration:none;color:inherit;background:${soft};border:1px solid ${colors.grid};border-radius:10px;padding:10px 12px;`);

  /* ── tags: merge by name across instances, 7-day series summed ── */
  function mergeTags(results) {
    const m = new Map();
    results.filter(r => r.ok).forEach(r => r.data.forEach(t => {
      const key = String(t.name).toLowerCase();
      const days = (t.history || []).map(h => Number(h.uses) || 0).reverse(); // oldest -> newest
      const o = m.get(key) || { name: t.name, days: [], accounts: 0, hosts: [] };
      days.forEach((v, i) => { o.days[i] = (o.days[i] || 0) + v; });
      o.accounts += Number((t.history || [])[0]?.accounts) || 0;
      o.hosts.push(r.host); m.set(key, o);
    }));
    return [...m.values()].map(o => {
      const n = o.days.length, today = o.days[n - 1] || 0;
      const prev = o.days.slice(0, -1);
      const avg = prev.length ? prev.reduce((a, b) => a + b, 0) / prev.length : 0;
      return { ...o, today, avg, total: o.days.reduce((a, b) => a + b, 0), delta: avg > 0 ? (today - avg) / avg : (today > 0 ? 1 : 0) };
    }).sort((a, b) => b.total - a.total);
  }
  function spark(days, color) {
    const w = 70, h = 24, mx = Math.max(1, ...days);
    const pts = days.map((v, i) => `${(i / Math.max(1, days.length - 1) * (w - 4) + 2).toFixed(1)},${(h - 2 - v / mx * (h - 4)).toFixed(1)}`).join(' ');
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="flex-shrink:0"><polyline fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" points="${pts}"/></svg>`;
  }
  const arrow = d => d > 0.15 ? { s: '▲', c: up } : d < -0.15 ? { s: '▼', c: down } : { s: '▬', c: colors.text };
  const star = name => {
    const on = saved.includes(name.toLowerCase());
    return btn(on ? '★' : '☆', e => {
      e.stopPropagation();
      saved = on ? saved.filter(s => s !== name.toLowerCase()) : [...saved, name.toLowerCase()];
      persist(); drawTabs(); load(true);
    }, `background:none;font-size:16px;padding:0 2px;color:${on ? '#f5b301' : colors.text};opacity:${on ? 1 : .5};`);
  };

  function showTags(tags, onlySaved) {
    body.innerHTML = '';
    if (onlySaved) tags = saved.map(s => tags.find(t => t.name.toLowerCase() === s) || { name: s, days: [], hosts: [], today: 0, avg: 0, total: 0, delta: 0, accounts: 0 });
    if (!tags.length) return body.appendChild(msg(onlySaved ? 'No saved tags yet' : 'No trending tags', onlySaved ? 'Tap ☆ on a tag to keep it here.' : ''));
    if (cloud) {
      const wrap = el('div', 'display:flex;flex-wrap:wrap;gap:6px 10px;align-items:baseline;justify-content:center;padding:10px 0;');
      const mx = Math.max(1, ...tags.map(t => t.total));
      tags.forEach(t => {
        const a = arrow(t.delta);
        const b = btn(`#${t.name}`, () => openDrill(t.name), `background:none;padding:0;font-weight:700;font-size:${Math.round(11 + 19 * Math.sqrt(t.total / mx))}px;color:${a.c === colors.text ? colors.accent : a.c};`);
        b.title = `${fmt(t.total)} uses in 7d, today ${fmt(t.today)}`;
        wrap.appendChild(b);
      });
      return body.appendChild(wrap);
    }
    tags.forEach((t, i) => {
      const a = arrow(t.delta), r = card('div');
      r.style.cssText += 'display:flex;align-items:center;gap:10px;cursor:pointer;';
      r.addEventListener('mouseenter', () => r.style.background = hover);
      r.addEventListener('mouseleave', () => r.style.background = soft);
      r.addEventListener('click', () => openDrill(t.name));
      const info = el('div', 'flex:1;min-width:0;');
      info.innerHTML = `<div style="font-weight:700;font-size:14px"><span style="opacity:.4;font-size:11px">${i + 1}</span> #${esc(t.name)}</div>
        <div style="font-size:11px;opacity:.6;margin-top:2px">${fmt(t.today)} today · ${fmt(t.total)}/7d${t.hosts.length > 1 ? ` · ${t.hosts.length} instances` : ''}</div>`;
      const trend = el('div', `font-size:11px;font-weight:700;color:${a.c};width:46px;text-align:right;flex-shrink:0;`, `${a.s} ${t.avg || t.today ? Math.abs(Math.round(t.delta * 100)) + '%' : ''}`);
      const sp = el('div'); sp.innerHTML = spark(t.days, a.c === colors.text ? colors.accent : a.c);
      r.append(info, sp, trend, star(t.name));
      body.appendChild(r);
    });
  }

  function showLinks(results) {
    body.innerHTML = '';
    const seen = new Set(), items = [];
    results.filter(r => r.ok).forEach(r => r.data.forEach(l => { if (!seen.has(l.url)) { seen.add(l.url); items.push({ ...l, host: r.host }); } }));
    items.sort((a, b) => (Number(b.history?.[0]?.uses) || 0) - (Number(a.history?.[0]?.uses) || 0));
    if (!items.length) return body.appendChild(msg('No trending links'));
    items.forEach(l => {
      const c = card('a'); c.href = l.url; c.target = '_blank'; c.rel = 'noopener noreferrer';
      c.style.cssText += 'display:flex;gap:10px;';
      if (l.image) { const im = el('img', `width:72px;height:54px;object-fit:cover;border-radius:6px;flex-shrink:0;background:${colors.grid};`); im.src = ctx.image(l.image); im.onerror = () => { im.style.display = 'none'; }; c.appendChild(im); }
      const d = el('div', 'flex:1;min-width:0;');
      d.innerHTML = `<div style="font-weight:700;font-size:13px;line-height:1.35">${esc(l.title || l.url)}</div>
        <div style="font-size:11px;opacity:.55;margin-top:4px">${esc(l.provider_name || '')} · 🔁 ${fmt(l.history?.[0]?.uses)} today · via ${esc(l.host)}</div>`;
      c.appendChild(d); body.appendChild(c);
    });
  }

  function postCard(p) {
    const c = card('a'); c.href = p.url; c.target = '_blank'; c.rel = 'noopener noreferrer';
    const a = p.account || {}, txt = textOf(p.content), long = txt.length > 280;
    const hd = el('div', 'display:flex;align-items:center;gap:8px;margin-bottom:6px;');
    const av = el('img', `width:30px;height:30px;border-radius:50%;object-fit:cover;background:${colors.grid};`); av.src = ctx.image(a.avatar_static || a.avatar || ''); av.onerror = () => { av.style.display = 'none'; };
    const nm = el('div', 'flex:1;min-width:0;font-size:12px;'); nm.innerHTML = `<b>${esc(a.display_name || a.username || '?')}</b> <span style="opacity:.5">@${esc(a.acct || '')}</span>`;
    hd.append(av, nm, el('span', 'font-size:11px;opacity:.45;', rel(p.created_at)));
    const t = el('div', 'font-size:13px;line-height:1.5;white-space:pre-wrap;word-break:break-word;margin-bottom:6px;', long ? txt.slice(0, 280).trimEnd() + '…' : txt);
    c.append(hd, t);
    if (long) { let open = false; c.appendChild(btn('Show more', e => { e.preventDefault(); e.stopPropagation(); open = !open; t.textContent = open ? txt : txt.slice(0, 280).trimEnd() + '…'; e.target.textContent = open ? 'Show less' : 'Show more'; }, `background:none;color:${colors.accent};font-size:12px;padding:0 0 6px;display:block;`)); }
    const m = p.media_attachments?.[0];
    if (m?.preview_url) { const im = el('img', 'width:100%;max-height:170px;object-fit:cover;border-radius:7px;margin-bottom:6px;display:block;'); im.src = ctx.image(m.preview_url); im.onerror = () => { im.style.display = 'none'; }; c.appendChild(im); }
    c.appendChild(el('div', 'font-size:12px;opacity:.6;display:flex;gap:14px;', `🔁 ${fmt(p.reblogs_count)}   ⭐ ${fmt(p.favourites_count)}   💬 ${fmt(p.replies_count)}`));
    return c;
  }
  function showPosts(results) {
    body.innerHTML = '';
    const items = [];
    results.filter(r => r.ok).forEach(r => r.data.forEach(p => items.push(p)));
    items.sort((a, b) => (b.reblogs_count + b.favourites_count) - (a.reblogs_count + a.favourites_count));
    if (!items.length) return body.appendChild(msg('No trending posts'));
    items.forEach(p => body.appendChild(postCard(p)));
  }

  async function openDrill(name) {
    drill = name; drawTabs();
    const my = ++seq;
    body.innerHTML = '';
    body.appendChild(btn('‹ Back', () => { drill = null; drawTabs(); load(); }, `background:none;color:${colors.accent};font-size:13px;font-weight:600;padding:0;text-align:left;`));
    body.appendChild(el('div', 'font-size:14px;font-weight:700;', `#${name}`));
    body.appendChild(el('div', 'opacity:.5;font-size:12px;', 'Loading…'));
    const rs = await Promise.all(instances.map(async h => ({ host: h, ...(await get(h, `/api/v1/timelines/tag/${encodeURIComponent(name)}?limit=20`)) })));
    if (my !== seq) return;
    drawStatus(rs);
    body.lastChild.remove();
    const items = rs.filter(r => r.ok).flatMap(r => r.data);
    const seen = new Set();
    const uniq = items.filter(p => !seen.has(p.url) && seen.add(p.url)).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    if (!uniq.length) return body.appendChild(msg(`No recent posts for #${name}`, rs.every(r => !r.ok) ? 'Every selected instance failed.' : ''));
    uniq.forEach(p => body.appendChild(postCard(p)));
  }

  async function load() {
    if (drill) return openDrill(drill);
    const my = ++seq;
    drawTabs();
    body.innerHTML = ''; body.appendChild(msg('Loading…'));
    const path = { tags: '/api/v1/trends/tags?limit=20', saved: '/api/v1/trends/tags?limit=20', links: '/api/v1/trends/links?limit=20', posts: '/api/v1/trends/statuses?limit=20' }[tab];
    const rs = await getAll(path);
    if (my !== seq) return;
    drawStatus(rs);
    if (rs.every(r => !r.ok)) {
      body.innerHTML = '';
      return body.appendChild(msg('Could not load trends from any selected instance', 'Check the red chips above, or pick another instance.'));
    }
    if (tab === 'tags') showTags(mergeTags(rs));
    else if (tab === 'saved') showTags(mergeTags(rs), true);
    else if (tab === 'links') showLinks(rs);
    else showPosts(rs);
  }

  drawChips();
  drawTabs();
  await load();
}
