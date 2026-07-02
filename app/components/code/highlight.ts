// Runtime syntax highlighting for the widget editor. Shiki turns source into
// theme-coloured `<span>`s; we feed those into Nuxt UI's <ProsePre> so the box
// chrome (copy button, filename header, theme tokens) comes from the design
// system while the colours come from Shiki.
//
// We mirror Nuxt UI's own defaults — `material-theme-lighter` for light mode and
// `material-theme-palenight` for dark — and emit dual-theme CSS variables
// (`defaultColor: false`) so a single render works in both colour modes; the
// `.dark` swap lives in main.css.

import { createHighlighter, type Highlighter } from 'shiki'

const THEMES = { light: 'material-theme-lighter', dark: 'material-theme-palenight' } as const
const LANGS = ['js', 'ts', 'vue', 'json', 'html', 'css', 'bash', 'markdown'] as const

let highlighterPromise: Promise<Highlighter> | null = null

function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: [THEMES.light, THEMES.dark],
      langs: [...LANGS]
    })
  }
  return highlighterPromise
}

/**
 * Highlight `code` and return only the inner `<code>` markup (the line spans),
 * ready to drop inside <ProsePre>'s own `<pre>`. Falls back to plain text on any
 * failure so the editor never breaks on an unknown language or load error.
 */
export async function highlightCode(code: string, lang = 'js'): Promise<string> {
  try {
    const hl = await getHighlighter()
    const safeLang = hl.getLoadedLanguages().includes(lang) ? lang : 'text'
    const html = hl.codeToHtml(code, {
      lang: safeLang,
      themes: THEMES,
      defaultColor: false
    })
    const inner = html.match(/<code[^>]*>([\s\S]*?)<\/code>/)
    return inner?.[1] ?? escapeHtml(code)
  } catch {
    return escapeHtml(code)
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
