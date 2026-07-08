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
const DANGEROUS_SELECTOR = 'script,style,iframe,object,embed,link,meta,base,form,svg,math'

/** Drop whitespace + C0 control chars (code point <= 0x20) so an obfuscated
 *  `java\tscript:` scheme can't slip past the URL check below. */
function stripControlChars(value: string): string {
  let out = ''
  for (const ch of value) if (ch.charCodeAt(0) > 0x20) out += ch
  return out
}

export function sanitizeDocHtml(html: string): string {
  // SSR / no-DOM: the app is ssr:false and MarkdownView renders client-side, so this
  // only runs where DOMParser exists. Fall back to the raw string otherwise.
  if (typeof DOMParser === 'undefined') return html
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
