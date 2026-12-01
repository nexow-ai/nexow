#!/usr/bin/env bun
// Generate the preview clips for Kwami's voice picker (Copilot → Kwami → Voice).
//
//   bun scripts/kwami-voice-samples.mjs            # writes public/voices/openai/<voice>.mp3
//   bun scripts/kwami-voice-samples.mjs --force    # regenerate existing clips too
//
// One short clip per Realtime voice (~25 KB each), so previews are free, instant and
// work signed-out. Reads OPENAI_API_KEY (or NUXT_OPENAI_API_KEY) from the environment
// or .env. Uses the Speech API, which takes the same voice names as the Realtime API;
// OpenAI shuts that endpoint's models down on 2027-01-06 — the clips are static files,
// so they keep working; regenerate from Realtime if a voice is ever added after that.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const OUT = join(ROOT, 'public/voices/openai')
const force = process.argv.includes('--force')

// Keep in sync with OPENAI_VOICES / VOICE_SAMPLE_TEXT in app/kwami/voice/voicePersonas.ts.
const VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse']
const TEXT = "Hi, I'm Nexow. Ask me about your markets, your widgets, or anything on your screen."

function readKey() {
  const fromEnv = process.env.OPENAI_API_KEY || process.env.NUXT_OPENAI_API_KEY
  if (fromEnv) return fromEnv
  try {
    const env = readFileSync(join(ROOT, '.env'), 'utf8')
    const m = env.match(/^(?:NUXT_)?OPENAI_API_KEY=["']?([^"'\n]+)/m)
    return m?.[1] ?? ''
  } catch {
    return ''
  }
}

const key = readKey()
if (!key) {
  console.error('No OPENAI_API_KEY in the environment or .env')
  process.exit(1)
}
mkdirSync(OUT, { recursive: true })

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
