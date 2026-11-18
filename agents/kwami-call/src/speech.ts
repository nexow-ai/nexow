// Kwami's mouth: OpenAI speech (PCM 24 kHz mono) → 10 ms frames for a LiveKit AudioSource.

import { SAMPLE_RATE } from './transcriber'

export const TTS_MODEL = 'gpt-4o-mini-tts'
export const TTS_VOICE = 'coral'

/** Synthesize `text` to raw PCM16 (24 kHz, mono, little-endian). */
export async function synthesize(apiKey: string, text: string, fetchImpl: typeof fetch = fetch): Promise<Int16Array> {
  const res = await fetchImpl('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: TTS_MODEL, voice: TTS_VOICE, input: text, response_format: 'pcm' })
  })
  if (!res.ok) throw new Error(`tts ${res.status}`)
  const buf = new Uint8Array(await res.arrayBuffer())
  const even = buf.byteLength - (buf.byteLength % 2)
  return new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + even))
}

/** Split PCM into 10 ms chunks (240 samples) — what AudioSource.captureFrame expects. */
export function* frames(pcm: Int16Array, samplesPerFrame = SAMPLE_RATE / 100): Generator<Int16Array> {
  for (let i = 0; i < pcm.length; i += samplesPerFrame) {
    const chunk = pcm.subarray(i, Math.min(i + samplesPerFrame, pcm.length))
    if (chunk.length === samplesPerFrame) yield chunk
    else {
      const padded = new Int16Array(samplesPerFrame)
      padded.set(chunk)
      yield padded
    }
  }
}
