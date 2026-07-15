// Runtime syntax highlighting for the widget editor. Shiki turns source into
// theme-coloured `<span>`s matching Nuxt UI ProsePre (material-theme-lighter /
// material-theme-palenight). Client-only — see highlight.client.ts header.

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

function normalizeLang(lang: string): string {
  const normalized = LANG_ALIASES[lang] ?? lang
  return LOADED_LANGS.has(normalized) ? normalized : 'javascript'
}

function shikiOptions(lang: string) {
  return {
    lang: normalizeLang(lang),
    themes: THEMES,
    defaultColor: false
  } as const
}

/**
 * Full Shiki `<pre class="shiki shiki-themes …">` HTML — same output Nuxt UI
 * ProsePre expects. Use with v-html.
 */
export async function highlightCodeHtml(code: string, lang = 'js'): Promise<string> {
  try {
    const hl = await getHighlighter()
    return hl.codeToHtml(code ?? '', shikiOptions(lang))
  } catch {
    return `<pre class="shiki shiki-themes material-theme-lighter material-theme material-theme-palenight"><code>${escapeHtml(code ?? '')}</code></pre>`
  }
}

/**
 * Inner `<code>` markup only (line spans), for callers that supply their own `<pre>`.
 */
export async function highlightCode(code: string, lang = 'js'): Promise<string> {
  try {
    const html = await highlightCodeHtml(code, lang)
    const inner = html.match(/<code[^>]*>([\s\S]*?)<\/code>/)
    return inner?.[1] ?? escapeHtml(code ?? '')
  } catch {
    return escapeHtml(code ?? '')
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
