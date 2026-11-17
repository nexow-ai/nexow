export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = `<div style="padding:16px;color:${c.text};font:14px system-ui">Loading artwork…</div>`;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]));
  let last = ctx.state.art || null;
  const paint = (art, msg) => {
    const body = art ? `
      <div style="flex:1;min-height:0;display:flex;justify-content:center;align-items:center;background:${c.grid}33;border-radius:8px;overflow:hidden">
        <img src="${ctx.image(art.img)}" alt="${esc(art.alt || art.title)}" style="max-width:100%;max-height:100%;object-fit:contain"></div>
      <div style="margin-top:10px">
        <div style="font-size:17px;font-weight:600;overflow-wrap:anywhere">${esc(art.title)}</div>
        <div style="opacity:.85;overflow-wrap:anywhere">${esc((art.artist || 'Unknown artist').split('\n')[0])}</div>
        <div style="opacity:.7;font-size:13px">${esc(art.year)} · ${esc(art.museum)}</div>
      </div>` : `<div style="flex:1;display:flex;align-items:center">${esc(msg || '')}</div>`;
    ctx.mount.innerHTML = `<div style="height:100%;box-sizing:border-box;padding:12px;display:flex;flex-direction:column;color:${c.text};font:14px system-ui;overflow:auto">
      ${body}
      ${art && msg ? `<div style="color:${c.down};font-size:12px;margin-top:4px">${esc(msg)} (showing last artwork)</div>` : ''}
      <button id="n" style="margin-top:10px;min-height:44px;border:0;border-radius:8px;background:${c.accent};color:#fff;font-size:15px;cursor:pointer">Another random artwork</button></div>`;
    ctx.mount.querySelector('#n').onclick = load;
  };
  let busy = false;
  async function load() {
    if (busy) return; busy = true;
    const b = ctx.mount.querySelector('#n'); if (b) { b.textContent = 'Loading…'; b.disabled = true; }
    try {
      const page = 1 + Math.floor(Math.random() * 300);
      const r = await ctx.data.http({ url: `https://api.artic.edu/api/v1/artworks/search?query[term][is_public_domain]=true&fields=id,title,artist_display,date_display,image_id,thumbnail&limit=20&page=${page}`, cacheSeconds: 0 });
      if (r.status !== 200) throw new Error('Art Institute API returned ' + r.status);
      const items = (r.data?.data || []).filter(d => d.image_id);
      if (!items.length) throw new Error('No artwork found, try again');
      const d = items[Math.floor(Math.random() * items.length)];
      last = { title: d.title, artist: d.artist_display, year: d.date_display, museum: 'Art Institute of Chicago', alt: d.thumbnail?.alt_text, img: `https://www.artic.edu/iiif/2/${d.image_id}/full/843,/0/default.jpg` };
      ctx.setState({ art: last });
      paint(last);
    } catch (e) { paint(last, e.message); }
    busy = false;
  }
  if (last) paint(last);
  load();
}
