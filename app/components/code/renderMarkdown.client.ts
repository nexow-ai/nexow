// Async markdown → HTML with Shiki-highlighted fenced code blocks. Client-only
// (Shiki is kept out of the Worker bundle — see highlight.client.ts).

import { marked, type Token, type Tokens } from 'marked'
import { highlightCode } from '~/components/code/highlight.client'

const CODE_PRE_CLASS =
  'shiki m-0 rounded-lg border border-default bg-default/40 p-2 font-mono text-[11px] leading-relaxed [&_.line]:block overflow-x-auto my-2'

async function renderCodeBlock(code: string, lang?: string): Promise<string> {
  const inner = await highlightCode(code, lang || 'javascript')
  return `<pre class="${CODE_PRE_CLASS}"><code>${inner}</code></pre>`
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
