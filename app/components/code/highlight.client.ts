// Runtime syntax highlighting for the widget editor. Shiki turns source into
// theme-coloured `<span>`s; we feed those into Nuxt UI's <ProsePre> so the box
// chrome (copy button, filename header, theme tokens) comes from the design
// system while the colours come from Shiki.
//
// We mirror Nuxt UI's own defaults — `material-theme-lighter` for light mode and
// `material-theme-palenight` for dark — and emit dual-theme CSS variables
// (`defaultColor: false`) so a single render works in both colour modes; the
// `.dark` swap lives in main.css.
//
// Client-only (.client.ts): importing `shiki` main pulls bundle-full (~300 langs)
// into the Cloudflare Worker and blows the 3 MiB deploy limit. createHighlighterCore
// with explicit lang/theme imports keeps only what CodeBlock needs.

import { createHighlighterCore, type HighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import langBash from '@shikijs/langs/bash'
import langCss from '@shikijs/langs/css'
import langHtml from '@shikijs/langs/html'
import langJavaScript from '@shikijs/langs/javascript'
import langJson from '@shikijs/langs/json'
import langMarkdown from '@shikijs/langs/markdown'
import langTypeScript from '@shikijs/langs/typescript'
import langVue from '@shikijs/langs/vue'
import themeDark from '@shikijs/themes/material-theme-palenight'
import themeLight from '@shikijs/themes/material-theme-lighter'

const THEMES = { light: 'material-theme-lighter', dark: 'material-theme-palenight' } as const

const LANG_ALIASES: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  sh: 'bash',
  md: 'markdown'
}

const LOADED_LANGS = new Set([
  'javascript',
  'typescript',
  'vue',
  'json',
  'html',
  'css',
  'bash',
  'markdown'
])

let highlighterPromise: Promise<HighlighterCore> | null = null

function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [themeLight, themeDark],
      langs: [
        langJavaScript,
        langTypeScript,
        langVue,
        langJson,
        langHtml,
        langCss,
        langBash,
        langMarkdown
      ],
      engine: createJavaScriptRegexEngine()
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
    const normalized = LANG_ALIASES[lang] ?? lang
    const safeLang = LOADED_LANGS.has(normalized) ? normalized : 'javascript'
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
