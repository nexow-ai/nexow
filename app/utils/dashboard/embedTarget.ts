// What site a widget is showing, read back out of its code.
//
// A widget that calls ctx.embed.web()/ctx.embed.media() does NOT paint the site
// itself: the sandbox asks the host, and the host lays the real <iframe> over the
// sandbox (see Runtime.vue + MediaEmbed.vue). The sandbox's own DOM is left
// holding whatever it rendered before the call — for the "Embed a link" starter
// widget, the string "Loading embed…" on a white background.
//
// That matters here because a thumbnail is rasterized INSIDE the sandbox (it is
// the only context that can), so an embed widget's capture is a white rectangle.
// A LIVE widget's embed is known exactly (useWidgetEmbeds, fed by the runtime);
// an ARCHIVED library entry has no runtime, so its site has to be recovered from
// its code — which is what this does.
//
// Deliberately a shallow read of a literal argument, not an evaluator: a widget
// that builds its URL at runtime is simply not recognised, and gets the ordinary
// icon fallback. Guessing there would be worse than not guessing.

/** `ctx.embed.web({ url: "https://…" })` / `.media(...)`, including the starter
 *  widget's `const embed = {"url":"…"}` (the arg is a variable there, so the
 *  object literal is what has to match). */
const EMBED_CALL_RE = /\bembed\s*\.\s*(?:web|media)\s*\(/
// Quoted or bare key, and the \b keeps it off `imageUrl:` / `thumbUrl:`.
const URL_LITERAL_RE = /\burl["']?\s*:\s*["'](https?:\/\/[^"']+)["']/i

/**
 * The site an embed widget points at, or null when the code embeds nothing (or
 * builds its URL somewhere this can't see).
 */
export function embedUrlFromCode(code: string | undefined | null): string | null {
  if (!code || !EMBED_CALL_RE.test(code)) return null
  const url = URL_LITERAL_RE.exec(code)?.[1]
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

/** `bloomberg.com` — what a row labels the site with when nothing was unfurled. */
export function siteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * The site's own favicon, guessed from its origin.
 *
 * The unfurler returns the declared one (server/utils/linkPreview.ts), but that
 * costs a round trip per row and is auth-gated — far too much for a 28px box in a
 * list. /favicon.ico is right for most sites and simply 404s otherwise, which
 * CommunityLinkProviderLogo already degrades to a glyph.
 */
export function faviconUrl(url: string): string | null {
  try {
    const { protocol, origin } = new URL(url)
    if (protocol !== 'http:' && protocol !== 'https:') return null
    return `${origin}/favicon.ico`
  } catch {
    return null
  }
}
