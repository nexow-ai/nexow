// Client wrapper around the /api/links/generate streaming route. Mirrors
// useWidgetAI but generates a Link module (exports connect(ctx)) instead of a
// widget. Reuses sanitizeCode and the /api/widgets/title route.

import { ref } from 'vue'
import { sanitizeCode } from '~/composables/useWidgetAI'

/** Context about one endpoint widget, so the model knows what it emits/accepts. */
export interface LinkEndpointInfo {
  code: string
  history?: { prompt: string }[]
}

export interface LinkGenerateInput {
  prompt: string
  bidirectional: boolean
  previousCode?: string
  history?: { prompt: string }[]
  source: LinkEndpointInfo
  target: LinkEndpointInfo
}

export function useLinkAI() {
  const generating = ref(false)
  const streamedCode = ref('')
  const error = ref<string | null>(null)

  async function generate(input: LinkGenerateInput): Promise<string> {
    generating.value = true
    streamedCode.value = ''
    error.value = null
    try {
      const res = await fetch('/api/links/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input)
      })
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => '')
        throw new Error(text || `Generation failed (${res.status})`)
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        streamedCode.value = buffer
      }
      buffer += decoder.decode()
      const code = sanitizeCode(buffer)
      streamedCode.value = code
      return code
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      generating.value = false
    }
  }

  /** Short human title for a Link, derived from its prompt (empty on failure). */
  async function generateTitle(prompt: string): Promise<string> {
    const text = prompt.trim()
    if (!text) return ''
    try {
      const res = await fetch('/api/widgets/title', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: text })
      })
      if (!res.ok) return ''
      const data = (await res.json()) as { title?: string }
      return (data.title ?? '').trim()
    } catch {
      return ''
    }
  }

  return { generating, streamedCode, error, generate, generateTitle }
}
