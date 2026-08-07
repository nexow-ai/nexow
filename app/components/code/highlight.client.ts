// Runtime syntax highlighting for the widget editor. Shiki turns source into
// theme-coloured `<span>`s matching Nuxt UI ProsePre (material-theme-lighter /
// material-theme-palenight). Client-only — see highlight.client.ts header.
//
// Every shiki package is dynamically imported inside getHighlighter(), the same
// lazy-only-on-first-use pattern app/connections/providers/ccxt.ts uses: this
// module is reachable from the permanently-mounted Copilot panel (via
// MarkdownBody → renderMarkdown.client) and from CodeBlock (used across
// widgets/links/copilot), so a static import here would load ~8 language
// grammars + 2 themes for every session regardless of whether anything is ever
// highlighted.

import type { HighlighterCore } from 'shiki/core'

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

async function loadHighlighter(): Promise<HighlighterCore> {
  const [
    { createHighlighterCore },
    { createJavaScriptRegexEngine },
    { default: langJavaScript },
    { default: langTypeScript },
    { default: langVue },
    { default: langJson },
    { default: langHtml },
    { default: langCss },
    { default: langBash },
    { default: langMarkdown },
    { default: themeLight },
    { default: themeDark }
  ] = await Promise.all([
    import('shiki/core'),
    import('shiki/engine/javascript'),
    import('@shikijs/langs/javascript'),
    import('@shikijs/langs/typescript'),
    import('@shikijs/langs/vue'),
    import('@shikijs/langs/json'),
    import('@shikijs/langs/html'),
    import('@shikijs/langs/css'),
    import('@shikijs/langs/bash'),
    import('@shikijs/langs/markdown'),
    import('@shikijs/themes/material-theme-lighter'),
    import('@shikijs/themes/material-theme-palenight')
  ])
  return createHighlighterCore({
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

function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) highlighterPromise = loadHighlighter()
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
