// Async markdown → HTML with Shiki-highlighted fenced code blocks. Client-only
// (Shiki is kept out of the Worker bundle — see highlight.client.ts).

import { marked, type Token, type Tokens } from 'marked'
import { safeMarked } from '~/utils/security/safeMarkdown'
import { highlightCodeHtml } from '~/components/code/highlight.client'
import { isMermaidLang } from '~/widgets/docsMedia'

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** A ```mermaid block: its source, readable as-is, until enhanceDocs draws it. */
function mermaidPlaceholder(code: string): string {
  return `<div class="md-mermaid"><pre class="my-2 overflow-x-auto"><code class="language-mermaid">${escapeHtml(code)}</code></pre></div>`
}

async function renderCodeBlock(code: string, lang?: string): Promise<string> {
  const html = await highlightCodeHtml(code, lang || 'javascript')
  return html.replace(
    '<pre',
    '<pre class="my-2 overflow-x-auto"'
  )
}

/** Parse markdown and syntax-highlight every fenced code block. Raw HTML and unsafe link
 *  schemes are neutralised (safeMarked) unless the source is `trusted` app-authored docs. */
export async function renderMarkdownHtml(source: string, trusted = false): Promise<string> {
  const md = trusted ? marked : safeMarked
  const tokens = md.lexer(source ?? '', { gfm: true })
  const parts = await Promise.all(
    tokens.map(async (token) => {
      if (token.type === 'code') {
        const t = token as Tokens.Code
        if (isMermaidLang(t.lang)) return mermaidPlaceholder(t.text)
        return renderCodeBlock(t.text, t.lang)
      }
      return md.parser([token] as Token[])
    })
  )
  return parts.join('')
}
