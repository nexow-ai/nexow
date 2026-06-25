// The codegen transport shared by useWidgetAI and useLinkAI. It hides the one
// thing that differs between the two AI modes (see useApiKey):
//
//   - private:   talk to api.anthropic.com directly from the browser with the
//                user's own key. The key never touches our server.
//   - platform:  POST to the existing Nitro proxy route, which streams back the
//                model output using the deployment's server-side key.
//
// Both branches converge on the same contract: stream text deltas to `onText`
// (with the full buffer so far) and resolve with the final raw text.

import { useApiKey, createBrowserAnthropic } from '~/composables/useApiKey'
import { TITLE_MODEL, TITLE_SYSTEM_PROMPT, sanitizeTitle } from '~/utils/titleContract'

export interface StreamOptions {
  /** Direct-mode request (private). */
  model: string
  system: string
  /** The single user message content built client-side from the contract helpers. */
  userContent: string
  maxTokens: number
  thinking?: boolean
  /** Proxy-mode request (platform). */
  endpoint: string
  body: unknown
  /** Called with the full accumulated text each time more arrives. */
  onText: (full: string) => void
}

export async function streamCompletion(opts: StreamOptions): Promise<string> {
  const { mode, apiKey } = useApiKey()

  if (mode.value === 'private') {
    if (!apiKey.value) {
      throw new Error('No Anthropic API key set. Add one in Settings → General, or switch to platform mode.')
    }
    const client = await createBrowserAnthropic(apiKey.value)
    let buffer = ''
    const stream = client.messages.stream({
      model: opts.model,
      max_tokens: opts.maxTokens,
      ...(opts.thinking ? { thinking: { type: 'adaptive' as const } } : {}),
      system: opts.system,
      messages: [{ role: 'user', content: opts.userContent }]
    })
    stream.on('text', (delta) => {
      buffer += delta
      opts.onText(buffer)
    })
    await stream.finalMessage()
    return buffer
  }

  // platform: stream from the Nitro proxy (existing behavior).
  const res = await fetch(opts.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(opts.body)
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
    opts.onText(buffer)
  }
  buffer += decoder.decode()
  opts.onText(buffer)
  return buffer
}

/**
 * Short human title for a prompt. Mirrors server/api/widgets/title.post.ts in
 * private mode. Never throws — returns '' so auto-naming fails silently and the
 * default title stays in place.
 */
export async function generateTitle(prompt: string): Promise<string> {
  const text = prompt.trim()
  if (!text) return ''
  const { mode, apiKey } = useApiKey()
  try {
    if (mode.value === 'private') {
      if (!apiKey.value) return ''
      const client = await createBrowserAnthropic(apiKey.value)
      const message = await client.messages.create({
        model: TITLE_MODEL,
        max_tokens: 32,
        system: TITLE_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: text }]
      })
      const raw = message.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
      return sanitizeTitle(raw)
    }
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
