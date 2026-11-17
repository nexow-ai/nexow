// UK grid (Carbon Intensity API) + Germany mix (Energy-Charts) with tabs, compare and greenest-window bar.
const UK = 'https://api.carbonintensity.org.uk';
const DE = 'https://api.energy-charts.info/public_power';
const COL = { biomass: '#6b8e23', coal: '#555', imports: '#9b8bd1', gas: '#e08a3c', nuclear: '#c75d9b', other: '#999', hydro: '#2f7fd1', solar: '#f2c230', wind: '#35b6a5' };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hhmm = d => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const iso = d => new Date(Math.floor(d / 1800000) * 1800000).toISOString().slice(0, 16) + 'Z';
function deKey(n) {
  const s = n.toLowerCase();
  if (/consumption|cross border|load|share|residual|pumped/.test(s) && !/generation/.test(s)) return null;
  if (s.includes('solar')) return 'solar';
  if (s.includes('wind')) return 'wind';
  if (s.includes('hydro') || s.includes('run-of-river') || s.includes('water')) return 'hydro';
  if (s.includes('biomass')) return 'biomass';
  if (s.includes('nuclear')) return 'nuclear';
  if (s.includes('gas')) return 'gas';
  if (s.includes('coal') || s.includes('lignite')) return 'coal';
  return 'other';
}
const GROUP = { solar: 'Renewable', wind: 'Renewable', hydro: 'Renewable', biomass: 'Renewable', nuclear: 'Nuclear', gas: 'Fossil', coal: 'Fossil', imports: 'Other', other: 'Other' };

async function getJson(ctx, url) {
  const r = await ctx.data.http({ url, cacheSeconds: 120, timeoutMs: 20000 });
  if (r.status !== 200 || !r.data) throw new Error('HTTP ' + r.status + ' from ' + new URL(url).host);
  return r.data;
}
async function loadUK(ctx) {
  const [cur, gen, fw] = await Promise.all([
    getJson(ctx, UK + '/intensity'), getJson(ctx, UK + '/generation'),
    getJson(ctx, UK + '/intensity/' + iso(Date.now()) + '/fw48h')]);
  const c = cur.data[0];
  return {
    now: c.intensity.actual ?? c.intensity.forecast, index: c.intensity.index, at: c.to,
    mix: (gen.data.generationmix || []).map(m => ({ k: m.fuel, v: m.perc })).filter(m => m.v > 0),
    fc: (fw.data || []).map(p => ({ t: Date.parse(p.from), v: p.intensity.forecast })).filter(p => p.v != null)
  };
}
async function loadDE(ctx) {
  const e = new Date(), s = new Date(Date.now() - 86400000);
  const d = x => x.toISOString().slice(0, 10);
  const j = await getJson(ctx, DE + '?country=de&start=' + d(s) + '&end=' + d(e));
  const ts = j.unix_seconds || [], pt = j.production_types || [];
  let idx = ts.length - 1;
  const solar = pt.find(p => /solar/i.test(p.name));
  while (idx > 0 && solar && solar.data[idx] == null) idx--;
  const acc = {};
  for (const p of pt) {
    const k = deKey(p.name), v = p.data[idx];
    if (!k || v == null || v <= 0) continue;
    acc[k] = (acc[k] || 0) + v;
  }
  const tot = Object.values(acc).reduce((a, b) => a + b, 0);
  if (!tot) throw new Error('No generation data');
  return { at: new Date(ts[idx] * 1000).toISOString(), mw: tot,
    mix: Object.entries(acc).map(([k, v]) => ({ k, v: v / tot * 100 })).sort((a, b) => b.v - a.v) };
}
function bestWindow(fc) {
  if (fc.length < 2) return null;
  let b = null;
  for (let i = 0; i < fc.length - 1; i++) {
    const a = (fc[i].v + fc[i + 1].v) / 2;
    if (!b || a < b.avg) b = { i, avg: a, t: fc[i].t };
  }
  return b;
}
function stack(mix) {
  const c = k => COL[String(k).toLowerCase()] || '#999';
  return `<div class=bar role=img aria-label="Generation mix">${mix.map(m => `<i style="width:${m.v}%;background:${c(m.k)}" title="${esc(m.k)} ${m.v.toFixed(1)}%"></i>`).join('')}</div>
  <div class=leg>${mix.map(m => `<span><b style="background:${c(m.k)}"></b>${esc(m.k)} ${m.v.toFixed(1)}%</span>`).join('')}</div>`;
}
function line(fc, best, col) {
  const W = 400, H = 120, mn = Math.min(...fc.map(p => p.v)), mx = Math.max(...fc.map(p => p.v)), r = Math.max(1, mx - mn);
  const x = i => i / (fc.length - 1) * W, y = v => H - 8 - (v - mn) / r * (H - 16);
  const pts = fc.map((p, i) => x(i).toFixed(1) + ',' + y(p.v).toFixed(1)).join(' ');
  const hl = best ? `<rect x="${x(best.i)}" y="0" width="${Math.max(6, x(1))}" height="${H}" fill="#2ecc71" opacity=".3"/>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:120px" role=img aria-label="48h forecast">${hl}<polyline fill=none stroke="${col}" stroke-width=2 vector-effect=non-scaling-stroke points="${pts}"/></svg>
  <div class=sub>min ${mn} · max ${mx} gCO₂/kWh · next 48h</div>`;
}
function renewable(mix) {
  return mix.reduce((a, m) => a + (GROUP[String(m.k).toLowerCase()] === 'Renewable' ? m.v : 0), 0);
}
function grouped(mix) {
  const g = {};
  mix.forEach(m => { const n = GROUP[String(m.k).toLowerCase()] || 'Other'; g[n] = (g[n] || 0) + m.v; });
  return g;
}

export async function render(ctx) {
  const T = ctx.theme.colors;
  ctx.mount.innerHTML = `<div style="padding:12px;color:${T.text}">Loading grid data…</div>`;
  let tab = ctx.state.tab || 'uk';
  let uk = ctx.state.uk || null, de = ctx.state.de || null, err = {};
  const root = document.createElement('div');
  root.style.cssText = `padding:10px;box-sizing:border-box;height:100%;overflow:auto;color:${T.text};font:14px system-ui`;
  const st = document.createElement('style');
  st.textContent = `.bar{display:flex;height:22px;border-radius:6px;overflow:hidden;margin:8px 0}.bar i{display:block;min-width:1px}
  .leg{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px}.leg b{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px}
  .tabs{display:flex;gap:6px;margin-bottom:10px}.tabs button{flex:1;min-height:44px;border:1px solid ${T.grid};background:transparent;color:${T.text};border-radius:8px;font-size:14px;cursor:pointer}
  .tabs button[aria-pressed=true]{background:${T.accent};color:#fff;border-color:${T.accent}}
  .big{font-size:40px;font-weight:700}.sub{font-size:12px;opacity:.7;margin:4px 0}.card{border:1px solid ${T.grid};border-radius:10px;padding:10px;margin-bottom:10px}
  .dish{background:rgba(46,204,113,.18);border:1px solid #2ecc71;border-radius:10px;padding:10px;margin-bottom:10px}.warn{color:#e67e22;font-size:12px}`;
  root.appendChild(st);
  const body = document.createElement('div');
  root.appendChild(body);
  ctx.mount.replaceChildren(root);

  const stale = (k, d) => err[k] ? `<div class=warn>⚠ ${esc(err[k])}${d ? ' — showing data from ' + hhmm(d.at) : ''}</div>` : '';
  function draw() {
    const tabs = [['uk', 'UK'], ['de', 'Germany'], ['cmp', 'Compare']].map(([k, l]) => `<button data-t="${k}" aria-pressed="${tab === k}">${l}</button>`).join('');
    let h = `<div class=tabs role=tablist>${tabs}</div>`;
    if (tab === 'uk') {
      if (!uk) h += err.uk ? `<div class=warn>${esc(err.uk)}</div>` : 'Loading…';
      else {
        const b = bestWindow(uk.fc);
        h += stale('uk', uk) + `<div class=card><div class=sub>UK carbon intensity</div><span class=big>${uk.now ?? '–'}</span> gCO₂/kWh <b>${esc(uk.index || '')}</b><div class=sub>as of ${hhmm(uk.at)}</div></div>`;
        if (b) h += `<div class=dish>🍽️ <b>Greenest hour for the dishwasher:</b> ${hhmm(b.t)}–${hhmm(b.t + 3600000)} <span class=sub>(avg ${Math.round(b.avg)} gCO₂/kWh${uk.now ? ', ' + Math.round((1 - b.avg / uk.now) * 100) + '% vs now' : ''})</span></div>`;
        h += `<div class=card><div class=sub>Generation mix (%)</div>${stack(uk.mix)}</div>`;
        h += `<div class=card><div class=sub>Forecast, green band = greenest hour</div>${uk.fc.length > 1 ? line(uk.fc, b, T.accent) : 'No forecast'}</div>`;
      }
    } else if (tab === 'de') {
      if (!de) h += err.de ? `<div class=warn>${esc(err.de)}</div>` : 'Loading…';
      else h += stale('de', de) + `<div class=card><div class=sub>Germany public net generation, ${hhmm(de.at)}</div><span class=big>${(de.mw / 1000).toFixed(1)}</span> GW<div class=sub>${renewable(de.mix).toFixed(0)}% renewable</div>${stack(de.mix)}</div><div class=sub>Source: Energy-Charts (Fraunhofer ISE)</div>`;
    } else {
      if (!uk || !de) h += 'Both datasets are needed — ' + esc(err.uk || err.de || 'loading…');
      else {
        const gu = grouped(uk.mix), gd = grouped(de.mix);
        const row = (n, m, g) => `<div class=card><b>${n}</b>${stack(m)}<div class=sub>${['Renewable', 'Fossil', 'Nuclear', 'Other'].map(k => k + ' ' + (g[k] || 0).toFixed(0) + '%').join(' · ')}</div></div>`;
        h += stale('uk', uk) + stale('de', de) + row('🇬🇧 United Kingdom', uk.mix, gu) + row('🇩🇪 Germany', de.mix, gd);
        h += `<div class=card>Renewable: UK <b>${renewable(uk.mix).toFixed(0)}%</b> vs DE <b>${renewable(de.mix).toFixed(0)}%</b>. UK intensity now <b>${uk.now} gCO₂/kWh</b>.</div><div class=sub>UK includes imports in its mix; Germany shows domestic generation only. Germany's intensity isn't published by this API.</div>`;
      }
    }
    body.innerHTML = h;
    body.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { tab = b.dataset.t; ctx.setState({ tab }); draw(); });
  }
  draw();

  async function refresh() {
    if (ctx.paused) return;
    await Promise.all([
      loadUK(ctx).then(d => { uk = d; delete err.uk; ctx.setState({ uk: { ...d, fc: d.fc.slice(0, 96) } }); }).catch(e => { err.uk = e.message; }),
      loadDE(ctx).then(d => { de = d; delete err.de; ctx.setState({ de }); }).catch(e => { err.de = e.message; })]);
    draw();
    if (uk) ctx.glance?.set({ template: 'metric', title: 'UK grid', value: String(uk.now ?? '–'), unit: 'gCO₂/kWh', subtitle: uk.index, staleAfter: 900 }).catch(() => {});
  }
  refresh();
  const iv = setInterval(refresh, 300000);
  ctx.onCleanup(() => clearInterval(iv));
  ctx.onResume(refresh);
}
