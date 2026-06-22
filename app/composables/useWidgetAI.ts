// Client wrapper around the /api/widgets/generate streaming route.

import { ref } from 'vue'

export interface GenerateInput {
  prompt: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: { id: string; name: string; connected: boolean }[]
}

/** Strip accidental markdown fences the model might add despite instructions. */
export function sanitizeCode(raw: string): string {
  let code = raw.trim()
  const fence = /^```(?:[a-zA-Z]+)?\n([\s\S]*?)\n```$/
  const m = code.match(fence)
  if (m && m[1] !== undefined) code = m[1]
  return code.trim()
}

export function useWidgetAI() {
  const generating = ref(false)
  const streamedCode = ref('')
  const error = ref<string | null>(null)

  /** Generate widget code; streams into `streamedCode` and resolves with the final source. */
  async function generate(input: GenerateInput): Promise<string> {
    generating.value = true
    streamedCode.value = ''
    error.value = null
    try {
      const res = await fetch('/api/widgets/generate', {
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

  /**
   * Ask the server for a short, human title derived from a widget's prompt.
   * Returns an empty string (never throws) so auto-naming can fail silently and
   * leave the default title in place.
   */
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
