// @vitest-environment node
//
// Kwami's Realtime protocol: the session must NEVER answer on its own (the Copilot does),
// speech goes out as out-of-band responses, and the server events map to session signals.
import { describe, expect, it } from 'vitest'
import { creditsForVoiceMinutes, PEG_CENTS, VOICE_CENTS_PER_MINUTE, VOICE_PREPAID_MINUTES } from '~/codegen/credits'
import { isBenignRealtimeError, readRealtimeEvent, realtimeSessionConfig, silenceEvents, speakEvent, speakerInstructions } from '~/kwami/voice/realtime'
import { validateVoiceSessionBody, validateVoiceTickBody } from '~/kwami/voice/sessionRequest'

describe('realtimeSessionConfig', () => {
  const base = { voice: 'cedar', speed: 1, delivery: 'Calm.', language: 'auto', mode: 'handsFree' as const }

  it('detects turns but never creates or interrupts a response by itself', () => {
    const c = realtimeSessionConfig(base) as { audio: { input: { turn_detection: Record<string, unknown>, transcription: Record<string, unknown> }, output: Record<string, unknown> }, output_modalities: string[] }
    expect(c.audio.input.turn_detection).toMatchObject({ type: 'semantic_vad', create_response: false, interrupt_response: false })
    expect(c.audio.input.transcription).not.toHaveProperty('language')
    expect(c.audio.output).toEqual({ voice: 'cedar', speed: 1 })
    expect(c.output_modalities).toEqual(['audio'])
  })

  it('push-to-talk turns detection off and pins the language', () => {
    const c = realtimeSessionConfig({ ...base, mode: 'pushToTalk', language: 'es' }) as { audio: { input: { turn_detection: unknown, transcription: Record<string, unknown> } } }
    expect(c.audio.input.turn_detection).toBeNull()
    expect(c.audio.input.transcription.language).toBe('es')
  })

  it('instructs a verbatim reader with the delivery', () => {
    expect(speakerInstructions('Warm.')).toMatch(/word for word[\s\S]*Delivery: Warm\./)
  })

  it('tells the voice to read each language with its native accent', () => {
    const auto = speakerInstructions('', 'auto')
    expect(auto).toMatch(/native accent/)
    expect(auto).toMatch(/Never read a text that is not English with an English accent/)
    expect(auto).not.toMatch(/listener's language/)
  })

  it('defaults the accent to the app language under auto, and to the pinned one otherwise', () => {
    const c = realtimeSessionConfig({ ...base, uiLanguage: 'fr' }) as { instructions: string, audio: { input: { transcription: Record<string, unknown> } } }
    expect(c.instructions).toMatch(/listener's language is French/)
    // The ears still detect: someone may speak English to a French app.
    expect(c.audio.input.transcription).not.toHaveProperty('language')
    const pinned = realtimeSessionConfig({ ...base, language: 'es', uiLanguage: 'fr' }) as { instructions: string }
    expect(pinned.instructions).toMatch(/Speak Spanish as a native Spanish speaker/)
    expect(pinned.instructions).not.toMatch(/French/)
  })

  it('ignores a language it does not know', () => {
    expect(speakerInstructions('', 'xx', 'yy')).not.toMatch(/listener's language|Speak .* as a native/)
  })
})

describe('speakEvent / silenceEvents', () => {
  it('speaks out of band so nothing joins the session context', () => {
    const e = speakEvent('c1', 'Hello.') as { response: Record<string, unknown> }
    expect(e.response).toMatchObject({ conversation: 'none', metadata: { kwami: 'c1' } })
    expect(JSON.stringify(e)).toContain('<read>Hello.</read>')
  })

  it('names the chunk language when it is known', () => {
    expect(JSON.stringify(speakEvent('c1', 'Bonjour.', 'fr'))).toContain('<read lang=\\"fr\\">Bonjour.</read>')
    expect(JSON.stringify(speakEvent('c1', 'Hi.', 'x" onload="'))).toContain('<read>Hi.</read>')
  })

  it('cancels before clearing the buffer', () => {
    expect(silenceEvents().map((e) => e.type)).toEqual(['response.cancel', 'output_audio_buffer.clear'])
  })
})

describe('readRealtimeEvent', () => {
  it('maps the events the session needs', () => {
    expect(readRealtimeEvent({ type: 'input_audio_buffer.speech_started' })).toEqual({ kind: 'speechStarted' })
    expect(readRealtimeEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i', transcript: ' hi ' })).toEqual({ kind: 'transcript', itemId: 'i', text: 'hi' })
    expect(readRealtimeEvent({ type: 'response.done', response: { status: 'cancelled', metadata: { kwami: 'c2' }, usage: { output_token_details: { audio_tokens: 90 } } } })).toEqual({
      kind: 'responseDone', chunkId: 'c2', status: 'cancelled', outputAudioTokens: 90
    })
    expect(readRealtimeEvent({ type: 'output_audio_buffer.cleared' })).toEqual({ kind: 'audioStopped' })
    expect(readRealtimeEvent({ type: 'error', error: { code: 'response_cancel_not_active', message: 'x' } })).toEqual({ kind: 'error', code: 'response_cancel_not_active', message: 'x' })
    expect(readRealtimeEvent({ type: 'rate_limits.updated' })).toBeNull()
    expect(readRealtimeEvent('junk')).toBeNull()
  })

  it('treats a cancel with nothing to cancel as harmless', () => {
    expect(isBenignRealtimeError('response_cancel_not_active')).toBe(true)
    expect(isBenignRealtimeError('session_expired')).toBe(false)
  })
})

describe('voice route bodies', () => {
  it('accepts a clean session body and clamps the rest', () => {
    const r = validateVoiceSessionBody({ sessionId: 'abc12345', voice: 'marin', speed: 3, delivery: ' a  b ', language: 'xx', mode: 'pushToTalk' })
    expect(r).toEqual({ ok: true, value: { sessionId: 'abc12345', voice: 'marin', speed: 1.5, delivery: 'a b', language: 'auto', mode: 'pushToTalk' } })
  })

  it('takes the app language as an optional accent hint', () => {
    const body = { sessionId: 'abc12345', voice: 'marin', language: 'auto' }
    const ok = validateVoiceSessionBody({ ...body, uiLanguage: 'fr' })
    expect(ok.ok && ok.value.uiLanguage).toBe('fr')
    for (const uiLanguage of ['auto', 'xx', 3, undefined]) {
      const r = validateVoiceSessionBody({ ...body, uiLanguage })
      expect(r.ok && 'uiLanguage' in r.value).toBe(false)
    }
  })

  it('refuses unknown voices and unsafe ids', () => {
    expect(validateVoiceSessionBody({ sessionId: 'abc12345', voice: 'nova' }).ok).toBe(false)
    expect(validateVoiceSessionBody({ sessionId: 'a:b', voice: 'marin' }).ok).toBe(false)
    expect(validateVoiceSessionBody(null).ok).toBe(false)
  })

  it('only takes ticks past the prepaid minutes and within the hour', () => {
    expect(validateVoiceTickBody({ sessionId: 'abc12345', minute: VOICE_PREPAID_MINUTES }).ok).toBe(false)
    expect(validateVoiceTickBody({ sessionId: 'abc12345', minute: VOICE_PREPAID_MINUTES + 1 }).ok).toBe(true)
    expect(validateVoiceTickBody({ sessionId: 'abc12345', minute: 61 }).ok).toBe(false)
    expect(validateVoiceTickBody({ sessionId: 'abc12345', minute: 3.5 }).ok).toBe(false)
  })
})

describe('creditsForVoiceMinutes', () => {
  it('bills the provider rate on the credit peg, never zero for a real minute', () => {
    expect(creditsForVoiceMinutes(0)).toBe(0)
    expect(creditsForVoiceMinutes(1)).toBe(Math.ceil((VOICE_CENTS_PER_MINUTE * 1_000_000) / PEG_CENTS))
    expect(creditsForVoiceMinutes(1)).toBeGreaterThan(0)
    expect(creditsForVoiceMinutes(2)).toBe(Math.ceil((VOICE_CENTS_PER_MINUTE * 2 * 1_000_000) / PEG_CENTS))
  })
})

describe('createSilenceTracker (barge-in that cannot be outrun)', () => {
  it('cancels a chunk created after the user talked over it, and cuts its audio', async () => {
    const { createSilenceTracker } = await import('~/kwami/voice/realtime')
    const t = createSilenceTracker()
    t.sent('k3')
    // The user starts talking before the server even created k3's response.
    expect(t.silence()).toEqual([{ type: 'response.cancel' }, { type: 'output_audio_buffer.clear' }])
    const created = t.onServerEvent({ type: 'response.created', response: { id: 'resp_1', metadata: { kwami: 'k3' } } })
    expect(created.send).toEqual([{ type: 'response.cancel', response_id: 'resp_1' }])
    const started = t.onServerEvent({ type: 'output_audio_buffer.started', response_id: 'resp_1' })
    expect(started).toEqual({ send: [{ type: 'output_audio_buffer.clear' }], suppress: true })
  })

  it('leaves later chunks alone and cancels the active response by id', async () => {
    const { createSilenceTracker } = await import('~/kwami/voice/realtime')
    const t = createSilenceTracker()
    t.sent('k1')
    t.onServerEvent({ type: 'response.created', response: { id: 'r1', metadata: { kwami: 'k1' } } })
    expect(t.silence()[0]).toEqual({ type: 'response.cancel', response_id: 'r1' })
    t.onServerEvent({ type: 'response.done', response: { id: 'r1', metadata: { kwami: 'k1' } } })
    t.sent('k2')
    expect(t.onServerEvent({ type: 'response.created', response: { id: 'r2', metadata: { kwami: 'k2' } } }).send).toEqual([])
    expect(t.onServerEvent({ type: 'output_audio_buffer.started', response_id: 'r2' }).suppress).toBe(false)
  })
})
