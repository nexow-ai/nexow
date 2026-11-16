// One OpenAI Realtime transcription socket per remote speaker: their audio in (24 kHz mono
// PCM16), finished utterances out. Same ears the in-browser Kwami uses (server VAD +
// gpt-4o-mini-transcribe, see app/kwami/voice/realtime.ts) — but here on a server socket,
// because the media arrives in this process, not a browser.

import WebSocket from 'ws'

export const TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe'
export const SAMPLE_RATE = 24_000

export interface TranscriberOptions {
  apiKey: string
  language?: string
  onUtterance: (text: string) => void
  onError?: (err: unknown) => void
}

export class Transcriber {
  private ws: WebSocket | null = null
  private ready = false
  private queue: string[] = []
  private closed = false

  constructor(private opts: TranscriberOptions) {}

  open(): void {
    const ws = new WebSocket('wss://api.openai.com/v1/realtime?intent=transcription', {
      headers: { authorization: `Bearer ${this.opts.apiKey}`, 'OpenAI-Beta': 'realtime=v1' }
    })
    this.ws = ws
    ws.on('open', () => {
      ws.send(JSON.stringify({
        type: 'transcription_session.update',
        session: {
          input_audio_format: 'pcm16',
          input_audio_transcription: { model: TRANSCRIBE_MODEL, ...(this.opts.language ? { language: this.opts.language } : {}) },
          turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 600 }
        }
      }))
      this.ready = true
      for (const chunk of this.queue.splice(0)) this.sendAudio(chunk)
    })
    ws.on('message', (raw) => {
      try {
        const ev = JSON.parse(String(raw)) as { type?: string, transcript?: string }
        if (ev.type === 'conversation.item.input_audio_transcription.completed' && ev.transcript?.trim()) {
          this.opts.onUtterance(ev.transcript.trim())
        }
      } catch (err) { this.opts.onError?.(err) }
    })
    ws.on('error', (err) => this.opts.onError?.(err))
    ws.on('close', () => { this.ready = false })
  }

  /** PCM16 little-endian bytes of one audio frame. */
  push(pcm16: Int16Array): void {
    if (this.closed) return
    const b64 = Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength).toString('base64')
    if (!this.ready) {
      if (this.queue.length < 200) this.queue.push(b64)
      return
    }
    this.sendAudio(b64)
  }

  private sendAudio(b64: string): void {
    try { this.ws?.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: b64 })) } catch (err) { this.opts.onError?.(err) }
  }

  close(): void {
    this.closed = true
    try { this.ws?.close() } catch { /* already closed */ }
  }
}
