#!/usr/bin/env bun
// Generate the preview clips for Kwami's voice picker (Copilot → Kwami → Voice).
//
//   bun scripts/kwami-voice-samples.mjs            # writes public/voices/openai/<voice>.mp3
//   bun scripts/kwami-voice-samples.mjs --force    # regenerate existing clips too
//   bun scripts/kwami-voice-samples.mjs --eleven   # writes public/voices/elevenlabs/<id>.mp3
//
// --eleven reads NUXT_ELEVENLABS_API_KEY; the Castilian voices need a paid ElevenLabs plan.
//
// One short clip per Realtime voice (~25 KB each), so previews are free, instant and
// work signed-out. Reads OPENAI_API_KEY (or NUXT_OPENAI_API_KEY) from the environment
// or .env. Uses the Speech API, which takes the same voice names as the Realtime API;
// OpenAI shuts that endpoint's models down on 2027-01-06 — the clips are static files,
// so they keep working; regenerate from Realtime if a voice is ever added after that.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const eleven = process.argv.includes('--eleven')
const OUT = join(ROOT, eleven ? 'public/voices/elevenlabs' : 'public/voices/openai')
const force = process.argv.includes('--force')

// Keep in sync with OPENAI_VOICES / VOICE_SAMPLE_TEXT in app/kwami/voice/voicePersonas.ts.
const VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse']
const TEXT = "Hi, I'm Nexow. Ask me about your markets, your widgets, or anything on your screen."
// Keep in sync with ELEVEN_VOICES in app/kwami/voice/voicePersonas.ts ([id, Castilian?]).
const ELEVEN = [
  ['21m00Tcm4TlvDq8ikWAM', false], ['pNInz6obpgDQGcFmaJgB', false],
  ['7ilYbYb99yBZGMUUKSaf', true], ['ERYLdjEaddaiN9sDjaMX', true], ['ZCh4e9eZSUf41K4cmCEL', true], ['KHCvMklQZZo0O30ERnVn', true],
  ['5IDdqnXnlsZ1FCxoOFYg', true], ['SDVJaMLoJa7wc3s2sn7d', true], ['y6WtESLj18d0diFRruBs', true], ['1eHrpOW5l98cxiSRjbzJ', true],
  ['43h7ymOnaaYdWr3dRbsS', true], ['RgXx32WYOGrd7gFNifSf', true], ['5egO01tkUjEzu7xSSE8M', true], ['9oWKy782oltLmeuOUdq7', true]
]
const TEXT_ES = 'Hola, soy Nexow. Pregúntame por tus mercados, tus widgets o lo que tengas en pantalla.'

function readKey() {
  const fromEnv = eleven ? process.env.NUXT_ELEVENLABS_API_KEY : process.env.OPENAI_API_KEY || process.env.NUXT_OPENAI_API_KEY
  if (fromEnv) return fromEnv
  try {
    const env = readFileSync(join(ROOT, '.env'), 'utf8')
    const m = env.match(eleven ? /^NUXT_ELEVENLABS_API_KEY=["']?([^"'\n]+)/m : /^(?:NUXT_)?OPENAI_API_KEY=["']?([^"'\n]+)/m)
    return m?.[1] ?? ''
  } catch {
    return ''
  }
}

const key = readKey()
if (!key) {
  console.error(eleven ? 'No NUXT_ELEVENLABS_API_KEY in the environment or .env' : 'No OPENAI_API_KEY in the environment or .env')
  process.exit(1)
}
mkdirSync(OUT, { recursive: true })

if (eleven) {
  for (const [id, castilian] of ELEVEN) {
    const file = join(OUT, `${id}.mp3`)
    if (existsSync(file) && !force) {
      console.log(`skip ${id} (exists)`)
      continue
    }
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${id}?output_format=mp3_44100_64`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
      body: JSON.stringify({ text: castilian ? TEXT_ES : TEXT, model_id: 'eleven_v4_turbo' })
    })
    if (!res.ok) {
      console.error(`fail ${id}: ${res.status} ${(await res.text()).slice(0, 200)}`)
      process.exitCode = 1
      continue
    }
    const buf = Buffer.from(await res.arrayBuffer())
    writeFileSync(file, buf)
    console.log(`wrote ${id} (${Math.round(buf.length / 1024)} KB)`)
  }
  process.exit()
}

for (const voice of VOICES) {
  const file = join(OUT, `${voice}.mp3`)
  if (existsSync(file) && !force) {
    console.log(`skip ${voice} (exists)`)
    continue
  }
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice, input: TEXT, response_format: 'mp3', instructions: 'Warm, natural and relaxed.' })
  })
  if (!res.ok) {
    console.error(`fail ${voice}: ${res.status} ${(await res.text()).slice(0, 200)}`)
    process.exitCode = 1
    continue
  }
  const buf = Buffer.from(await res.arrayBuffer())
  writeFileSync(file, buf)
  console.log(`wrote ${voice} (${Math.round(buf.length / 1024)} KB)`)
}
