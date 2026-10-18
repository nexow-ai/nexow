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

import type { GrammarState, HighlighterCore } from 'shiki/core'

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

/**
 * Highlight a buffer that GROWS — the live build stream — re-tokenizing only what is
 * new. Complete lines are tokenized once and kept, with the grammar state they end in;
 * each call tokenizes from there to the end (the still-open last line included).
 *
 * Re-highlighting the whole module instead cost ~85 ms per pass at 15KB, ~220 ms at
 * 30KB and ~430 ms at 45KB — on the main thread, every 90 ms throttle tick of a
 * build — so the stage lagged and the page stuttered behind a stream that was on time.
 * Measured identical output to a full pass, at ~7 ms a pass.
 *
 * A call that does not extend the previous one (a new file, a reset) starts over.
 * Returns one HTML string per source line. Calls must not overlap.
 */
export function streamHighlighter(lang = 'js'): (code: string) => Promise<string[]> {
  let doneText = ''
  let doneLines: string[] = []
  let state: GrammarState | undefined

  async function lines(code: string, grammarState: GrammarState | undefined) {
    const hl = await getHighlighter()
    const { hastToHtml } = await import('shiki/core')
    const root = hl.codeToHast(code, { ...shikiOptions(lang), grammarState })
    const inner = hastToHtml(root).match(/<code[^>]*>([\s\S]*?)<\/code>/)?.[1] ?? escapeHtml(code)
    return { html: inner.split('\n'), state: hl.getLastGrammarState(root) }
  }

  return async (code) => {
    try {
      if (!code.startsWith(doneText)) {
        doneText = ''
        doneLines = []
        state = undefined
      }
      const rest = code.slice(doneText.length)
      const cut = rest.lastIndexOf('\n')
      if (cut >= 0) {
        const settled = await lines(rest.slice(0, cut), state)
        doneLines = doneLines.concat(settled.html)
        state = settled.state
        doneText += rest.slice(0, cut + 1)
      }
      return doneLines.concat((await lines(code.slice(doneText.length), state)).html)
    } catch {
      doneText = ''
      doneLines = []
      state = undefined
      return escapeHtml(code).split('\n')
    }
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
