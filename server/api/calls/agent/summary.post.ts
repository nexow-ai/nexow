// After the call: turn the transcript into a summary + action items (kept in call_summaries,
// shown in the call history). Idempotent — a second call rewrites the same row. Done here, with
// the platform key, so the agent process never holds a model key for it. A call with almost
// nothing said gets no summary rather than an invented one.

import Anthropic from '@anthropic-ai/sdk'
import { requireAgent, agentCallId, loadAgentCall } from '../../../utils/callAgent'
import { readJsonBody } from '../../../utils/roomLive'
import { readEventEnv } from '../../../utils/runtimeEnv'
import { serviceRoleClient } from '../../../utils/supabaseService'

const MODEL = 'claude-haiku-5-5'
const MIN_SEGMENTS = 3
const MAX_SEGMENTS = 1500
const PROMPT_CHARS = 60_000

const SYSTEM = `You summarize a call transcript. Reply with ONLY a JSON object: {"summary": string, "action_items": string[]}.
"summary": 2-6 sentences, in the language the participants mostly spoke. "action_items": concrete follow-ups with the owner's name when it was said; [] if none. Do not invent anything that was not said.`

export default defineEventHandler(async (event) => {
  requireAgent(event)
  const body = await readJsonBody(event)
  const callId = agentCallId(body.callId)
  const db = serviceRoleClient()
  await loadAgentCall(db, callId, { allowEnded: true })

  const { data: segs } = await db.from('call_transcript_segments')
    .select('speaker_id, is_kwami, text').eq('call_id', callId).order('id').limit(MAX_SEGMENTS)
  if (!segs || segs.length < MIN_SEGMENTS) return { ok: true, skipped: 'too_short' }

  const ids = [...new Set(segs.map((s) => s.speaker_id).filter((x): x is string => !!x))]
  const { data: profiles } = ids.length ? await db.from('profiles').select('id, display_name, username').in('id', ids) : { data: [] }
  const nameOf = new Map((profiles ?? []).map((p) => [p.id, p.display_name || p.username || 'Someone']))
  const transcript = segs.map((s) => `${s.is_kwami ? 'Kwami' : nameOf.get(s.speaker_id ?? '') ?? 'Someone'}: ${s.text}`).join('\n').slice(0, PROMPT_CHARS)

  const config = useRuntimeConfig(event) as { anthropicApiKey?: string }
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw createError({ statusCode: 503, statusMessage: 'summary_unavailable' })

  let parsed: { summary: string, action_items: string[] } | null = null
  try {
    const res = await new Anthropic({ apiKey }).messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: SYSTEM,
      messages: [{ role: 'user', content: transcript }]
    })
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
    const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>
    if (typeof json.summary === 'string' && json.summary.trim()) {
      parsed = {
        summary: json.summary.trim().slice(0, 8000),
        action_items: Array.isArray(json.action_items) ? json.action_items.map(String).map((s) => s.slice(0, 300)).slice(0, 30) : []
      }
    }
  } catch (err) {
    console.error('[calls] summary failed', err instanceof Error ? err.message : err)
  }
  if (!parsed) throw createError({ statusCode: 502, statusMessage: 'summary_failed' })

  const { error } = await db.from('call_summaries').upsert({ call_id: callId, summary: parsed.summary, action_items: parsed.action_items })
  if (error) throw createError({ statusCode: 500, statusMessage: 'call_failed' })
  return { ok: true }
})
