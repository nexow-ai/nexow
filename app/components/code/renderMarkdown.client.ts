// Async markdown → HTML with Shiki-highlighted fenced code blocks. Client-only
// (Shiki is kept out of the Worker bundle — see highlight.client.ts).

import { marked, type Token, type Tokens } from 'marked'
import { highlightCodeHtml } from '~/components/code/highlight.client'

async function renderCodeBlock(code: string, lang?: string): Promise<string> {
  const html = await highlightCodeHtml(code, lang || 'javascript')
  return html.replace(
    '<pre',
    '<pre class="my-2 overflow-x-auto"'
  )
}

/** Parse markdown and syntax-highlight every fenced code block. */
export async function renderMarkdownHtml(source: string): Promise<string> {
  const tokens = marked.lexer(source ?? '', { gfm: true })
  const parts = await Promise.all(
    tokens.map(async (token) => {
      if (token.type === 'code') {
        const t = token as Tokens.Code
        return renderCodeBlock(t.text, t.lang)
      }
      return marked.parser([token] as Token[])
    })
  )
  return parts.join('')
}
