// A minimal starter widget for the empty-hero "Embed a link" tile: the user only
// gives a URL (no hint whether it's a video/track or a plain web page), so the
// generated module tries the trusted MEDIA embed first and falls back to the
// trusted WEB embed when the URL isn't a recognised media source — matching what
// ctx.embed.media / ctx.embed.web accept (see codegen/widgetPrompt.ts). Mirrors
// imageWidget.ts's shape: a tiny module written straight into a widget record, no
// AI turn involved.
export interface EmbedWidgetInput {
  url: string
  title?: string
}

export function embedWidgetTitle(url: string): string {
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, '')
    return hostname || 'Embed'
  } catch {
    return 'Embed'
  }
}

export function embedWidgetCode(input: EmbedWidgetInput): string {
  const embed = {
    url: input.url,
    title: (input.title ?? '').trim() || embedWidgetTitle(input.url)
  }

  return `export async function render(ctx) {
  const embed = ${JSON.stringify(embed)};
  ctx.mount.innerHTML = '<div style="padding:8px;font:12px ui-sans-serif,system-ui;color:var(--nexow-text,#a1a1aa)">Loading embed…</div>';
  try {
    try {
      await ctx.embed.media(embed);
    } catch {
      await ctx.embed.web(embed);
    }
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    ctx.mount.innerHTML = '<pre style="margin:0;padding:8px;white-space:pre-wrap;color:#f87171;font:12px ui-monospace,monospace"></pre>';
    ctx.mount.querySelector('pre').textContent = message;
  }
}
`
}
