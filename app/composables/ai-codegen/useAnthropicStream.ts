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

import { useApiKey, createBrowserAnthropic } from '~/composables/ai-codegen/useApiKey'
import { TITLE_MODEL, TITLE_SYSTEM_PROMPT, sanitizeTitle } from '~/ai-codegen/titleContract'
import { runWidgetToolLoop, type ToolDef } from '~/ai-codegen/widgetToolLoop'
import { cachedSystem, normalizeThinking } from '~/ai-codegen/config'

// Turn-reset marker the platform proxy emits between assistant turns of a tool
// loop: only text after the last one (the final, code-bearing turn) is kept. In
// practice tool turns are silent so it never fires; it's a safety net. Harmless
// when absent (single-turn responses never contain it).
const TURN_RESET = '\f'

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
  /** Retrieval tools. When present (and an executor is given), private mode runs a
   *  client-side tool loop; platform mode runs the same loop server-side. */
  tools?: ToolDef[]
  /** Resolves a tool call client-side (private mode only — platform reads docs on
   *  the server). */
  executeTool?: (name: string, input: Record<string, unknown>) => Promise<string>
  /** Cancels the in-flight request across all three transport paths. */
  signal?: AbortSignal
}

export async function streamCompletion(opts: StreamOptions): Promise<string> {
  const { mode, apiKey } = useApiKey()

  if (mode.value === 'private') {
    if (!apiKey.value) {
      throw new Error('No Anthropic API key set. Add your own key in Settings → General to generate — it stays in your browser.')
    }
    const client = await createBrowserAnthropic(apiKey.value)

    // Tool-using path: run the SAME loop the platform proxy runs, but execute tool
    // calls in the browser (reads docs from the client glob). Key never leaves the
    // browser. onText receives the current turn's text live, reset at each turn
    // boundary so only the final, code-bearing turn shows.
    if (opts.tools?.length && opts.executeTool) {
      let turnBuf = ''
      return runWidgetToolLoop({
        client: client as never,
        model: opts.model,
        maxTokens: opts.maxTokens,
        thinking: opts.thinking,
        system: opts.system,
        userContent: opts.userContent,
        tools: opts.tools,
        executeTool: opts.executeTool,
        signal: opts.signal,
        onTurnBoundary: () => {
          turnBuf = ''
          opts.onText(turnBuf)
        },
        onDelta: (delta) => {
          turnBuf += delta
          opts.onText(turnBuf)
        }
      })
    }

    let buffer = ''
    const thinking = normalizeThinking(opts.thinking)
    const stream = client.messages.stream({
      model: opts.model,
      max_tokens: opts.maxTokens,
      ...(thinking ? { thinking } : {}),
      system: cachedSystem(opts.system),
      messages: [{ role: 'user', content: opts.userContent }]
    }, opts.signal ? { signal: opts.signal } : undefined)
    stream.on('text', (delta) => {
      buffer += delta
      opts.onText(buffer)
    })
    await stream.finalMessage()
    return buffer
  }

  // platform: stream from the Nitro proxy (existing behavior). Carry the user's
  // selected model in the body so platform mode honors the Settings model picker
  // instead of always running Opus server-side (the server validates it).
  const res = await fetch(opts.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(opts.body as Record<string, unknown>), model: opts.model }),
    signal: opts.signal
  })
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '')
    throw new Error(text || `Generation failed (${res.status})`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  // Drop everything up to and including the last turn-reset marker, so a server-run
  // tool loop's intermediate turns never pollute the final code.
  const keepLastTurn = () => {
    const i = buffer.lastIndexOf(TURN_RESET)
    if (i >= 0) buffer = buffer.slice(i + 1)
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    keepLastTurn()
    opts.onText(buffer)
  }
  buffer += decoder.decode()
  keepLastTurn()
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
