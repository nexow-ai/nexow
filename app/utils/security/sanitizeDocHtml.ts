// Conservative defense-in-depth scrub for marked() output before it reaches a
// v-html sink (MarkdownView). See docs/SECURITY.md.
//
// The PRIMARY control is that the only markdown ever rendered is our own bundled
// connection docs (trusted, app-authored — loaded via connectionDocs' import.meta.glob,
// never user/network input). This scrub is belt-and-suspenders: if a future change
// ever routes untrusted markdown into the sink, script/handlers/javascript:-URLs are
// already neutralised. It deliberately preserves the safe subset the bundled docs
// rely on — including the raw table blocks in the OANDA v20 reference — so it can't
// disable the docs' own HTML.
//
// It is NOT a general-purpose HTML sanitizer. For genuinely untrusted input, use a
// vetted library (DOMPurify) instead of trusting this.

// Elements removed outright: they either execute code, pull remote resources, or
// change document semantics (base/meta/form) — none appear in the bundled docs.
const DANGEROUS_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'svg', 'math']
const DANGEROUS_SELECTOR = DANGEROUS_TAGS.join(',')

/** Inline event handlers (onclick / onerror / …) — the classic v-html vector. */
const EVENT_HANDLER_ATTR = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
/** Any URL-bearing attribute, captured so its value can be scheme-checked. */
const URL_ATTR = /\s+(href|src|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi

/** Drop whitespace + C0 control chars (code point <= 0x20) so an obfuscated
 *  `java\tscript:` scheme can't slip past the URL check below. */
function stripControlChars(value: string): string {
  let out = ''
  for (const ch of value) if (ch.charCodeAt(0) > 0x20) out += ch
  return out
}

/**
 * The no-DOM path (SSR / Workers, where DOMParser does not exist).
 *
 * This used to return the input UNCHANGED, on the premise that "the app is
 * ssr:false so this only ever runs client-side". That premise expired: `ssr:true`
 * is the default now and only '/' and '/share' opt out (see nuxt.config
 * routeRules), so every server-rendered page that renders markdown runs through
 * here — and MarkdownBody.vue has an explicit `import.meta.server` branch that
 * feeds the result straight into a v-html sink. The scrub was therefore silently
 * doing nothing on exactly the surface where the output is baked into HTML that
 * ships to the browser.
 *
 * Regexes are a bad HTML parser, which is why the DOM path is still preferred
 * wherever there is a DOM. This does not have to be a general-purpose sanitizer
 * (the module header's warning stands) — only strictly better than no scrub at
 * all, removing the same three classes the DOM path removes.
 */
function scrubWithoutDom(html: string): string {
  let out = html
  for (const tag of DANGEROUS_TAGS) {
    out = out
      .replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}\\s*>`, 'gi'), '')
      .replace(new RegExp(`</?${tag}\\b[^>]*>`, 'gi'), '')
  }
  return out
    .replace(EVENT_HANDLER_ATTR, '')
    .replace(URL_ATTR, (match, _attr, dq, sq, bare) =>
      stripControlChars(String(dq ?? sq ?? bare ?? '')).toLowerCase().startsWith('javascript:') ? '' : match
    )
}

export function sanitizeDocHtml(html: string): string {
  // No DOM (SSR / Workers) — scrub with the regex fallback rather than passing
  // the input through untouched. See scrubWithoutDom.
  if (typeof DOMParser === 'undefined') return scrubWithoutDom(html)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll(DANGEROUS_SELECTOR).forEach((el) => el.remove())
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on')) {
        // Inline event handlers (onclick / onerror / …) are the classic v-html vector.
        el.removeAttribute(attr.name)
        continue
      }
      if (name === 'href' || name === 'src' || name === 'xlink:href') {
        if (stripControlChars(attr.value).toLowerCase().startsWith('javascript:')) {
          el.removeAttribute(attr.name)
        }
      }
    }
  })
  return doc.body.innerHTML
}
