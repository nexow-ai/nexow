// A minimal starter widget for the empty-hero "Insert website" tile: the user only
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

/** Type "example.com" and mean it. A bare host is what people type; https is what
 *  the embed runtime requires (ctx.embed.web/ctx.embed.media both reject anything
 *  else — see ~/widgets/embedMedia), so fill it in rather than refusing over a
 *  missing prefix. An explicit `scheme://` is left alone — including `http://`,
 *  which is then rejected by name instead of being silently upgraded to a page
 *  nobody asked for. */
export function normalizeEmbedUrl(raw: string): string {
  const text = raw.trim()
  if (!text) return ''
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
}

/** Validate a typed URL the same way the runtime will (https only), so a URL this
 *  accepts is one ctx.embed.web/ctx.embed.media will actually render — accepting
 *  http:// here only to have it fail three layers down was a dead end. Returns the
 *  normalised absolute URL, or null for anything that can't be embedded. */
export function parseEmbedUrl(raw: string): string | null {
  const candidate = normalizeEmbedUrl(raw)
  if (!candidate) return null
  try {
    const url = new URL(candidate)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

export function embedWidgetTitle(url: string): string {
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, '')
    return hostname || 'Embed'
  } catch {
    return 'Embed'
  }
}

function embedWidgetPayload(input: EmbedWidgetInput): Required<EmbedWidgetInput> {
  return {
    url: input.url,
    title: (input.title ?? '').trim() || embedWidgetTitle(input.url)
  }
}

/** Empty widgets that should mount straight onto their "Insert website" URL form —
 *  the add palette's Website chip puts the id here, EmptyHero takes it out. */
export const openEmbedFormFor = new Set<string>()

/** The `const embed = {…};` line embedWidgetCode writes, on its own line. */
const EMBED_PAYLOAD_RE = /^ {2}const embed = (\{.*\});$/m

/**
 * The URL and title of a widget that is EXACTLY the "Insert website" starter — or
 * null for anything else.
 *
 * The check is a round trip (parse the payload back out, re-generate, compare)
 * rather than a pattern match, because the answer decides whether "Edit widget"
 * shows a URL field instead of the AI builder. A widget that merely calls
 * ctx.embed.web somewhere in code the model wrote has logic a URL field cannot
 * express, and reducing it to one would silently throw that logic away on save.
 * Only code this module itself could have produced round-trips.
 */
export function readEmbedWidget(code: string | null | undefined): EmbedWidgetInput | null {
  if (!code) return null
  const payload = EMBED_PAYLOAD_RE.exec(code)?.[1]
  if (!payload) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { url, title } = parsed as { url?: unknown; title?: unknown }
  if (typeof url !== 'string' || typeof title !== 'string') return null
  const input: EmbedWidgetInput = { url, title }
  return embedWidgetCode(input) === code ? input : null
}

export function embedWidgetCode(input: EmbedWidgetInput): string {
  const embed = embedWidgetPayload(input)

  return `export async function render(ctx) {
  const embed = ${JSON.stringify(embed)};
  ctx.mount.innerHTML = '<div style="padding:8px;font:12px var(--nexow-font,system-ui);color:var(--nexow-muted,#a1a1aa)">Loading embed…</div>';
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
