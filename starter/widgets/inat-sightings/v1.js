// iNaturalist research-grade observations as photo pins around a clicked map point.
export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:${c.text};font:14px sans-serif">Loading map…</div>`;
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);
  ctx.mount.innerHTML = `<div style="position:relative;width:100%;height:100%;min-height:260px;font:13px sans-serif">
    <div class="m" style="position:absolute;inset:0"></div>
    <div class="s" style="position:absolute;z-index:1000;left:8px;bottom:8px;right:8px;max-width:420px;padding:6px 10px;border-radius:8px;background:${c.background};color:${c.text};opacity:.95"></div></div>`;
  const mapEl = ctx.mount.querySelector('.m'), status = ctx.mount.querySelector('.s');
  const st = ctx.state.pt || { lat: 48.8566, lng: 2.3522 };
  const radiusKm = 5;
  const map = L.map(mapEl, { maxZoom: ctx.map.maxZoom }).setView([st.lat, st.lng], 13);
  const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
  const off = ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()));
  const layer = L.layerGroup().addTo(map);
  const center = L.circle([st.lat, st.lng], { radius: radiusKm * 1000, color: c.accent, weight: 1, fill: false }).addTo(map);
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => { off(); ro.disconnect(); map.remove(); });
  const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  let seq = 0;

  async function load(lat, lng) {
    const my = ++seq;
    status.textContent = 'Loading observations…';
    const url = `https://api.inaturalist.org/v1/observations?quality_grade=research&photos=true&lat=${lat}&lng=${lng}&radius=${radiusKm}&per_page=60&order_by=observed_on&order=desc&locale=en`;
    try {
      const r = await ctx.data.http({ url, cacheSeconds: 120 });
      if (my !== seq) return;
      if (r.status !== 200) throw new Error('iNaturalist HTTP ' + r.status);
      const rows = r.data?.results || [];
      layer.clearLayers();
      let n = 0;
      for (const o of rows) {
        const co = o.geojson?.coordinates, ph = o.photos?.[0];
        if (!co || !ph) continue;
        const name = o.taxon?.preferred_common_name || o.taxon?.name || o.species_guess || 'Unknown';
        const sci = o.taxon?.name || '';
        const sq = ph.url, med = (ph.url || '').replace('square', 'medium');
        const icon = L.divIcon({ className: '', iconSize: [44, 44], iconAnchor: [22, 22],
          html: `<img loading="lazy" src="${ctx.image(sq)}" style="width:44px;height:44px;object-fit:cover;border-radius:50%;border:3px solid ${c.accent};box-shadow:0 1px 4px #0008;background:#888">` });
        L.marker([co[1], co[0]], { icon, title: name }).addTo(layer).bindPopup(
          `<div style="width:220px"><img src="${ctx.image(med)}" style="width:100%;border-radius:6px"><b>${esc(name)}</b><br><i>${esc(sci)}</i><br>${esc(o.observed_on || '')} · ${esc(o.user?.login || '')}<br><a href="${esc(o.uri)}" target="_blank" rel="noopener">View on iNaturalist</a></div>`);
        n++;
      }
      status.textContent = n ? `${n} latest research-grade observations within ${radiusKm} km (of ${r.data.total_results}). Click the map to pick another point.`
        : `No research-grade observations with photos within ${radiusKm} km. Click elsewhere.`;
    } catch (e) {
      if (my === seq) status.textContent = 'Error: ' + (e.message || e) + ' — click the map to retry.';
    }
  }
  map.on('click', e => {
    const p = { lat: +e.latlng.lat.toFixed(5), lng: +e.latlng.lng.toFixed(5) };
    ctx.setState({ pt: p });
    center.setLatLng([p.lat, p.lng]);
    load(p.lat, p.lng);
  });
  ctx.onResume(() => { const p = ctx.state.pt || st; load(p.lat, p.lng); });
  load(st.lat, st.lng);
}
