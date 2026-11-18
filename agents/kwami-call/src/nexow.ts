// The agent's client for Nexow's server (server/api/calls/agent/*). Authenticated by the shared
// secret; every route re-checks the call, so a leaked secret still can't act on a call nobody
// invited Kwami to, and orders run as the speaker (never as the agent).

import type { KwamiMode } from './wake'
import type { Segment } from './batcher'

export interface CallState {
  open: boolean
  kind: 'dm' | 'group'
  mode: KwamiMode
  invokerId: string | null
  startedAt: string
  participants: { id: string, state: string, name: string }[]
}

export interface OrderResult {
  reply: string
  status: string
}

export class NexowApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export class NexowClient {
  constructor(private base: string, private secret: string, private fetchImpl: typeof fetch = fetch) {}

  private async call<T>(path: string, init: { method?: string, body?: unknown } = {}): Promise<T> {
    const res = await this.fetchImpl(`${this.base.replace(/\/+$/, '')}${path}`, {
      method: init.method ?? 'POST',
      headers: { 'content-type': 'application/json', 'x-nexow-agent-secret': this.secret },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
    })
    if (!res.ok) throw new NexowApiError(res.status, `${path} → ${res.status}`)
    return (await res.json()) as T
  }

  state(callId: string): Promise<CallState> {
    return this.call(`/api/calls/agent/state?callId=${encodeURIComponent(callId)}`, { method: 'GET' })
  }

  transcript(callId: string, segments: Segment[]): Promise<{ stored: number }> {
    return this.call('/api/calls/agent/transcript', { body: { callId, segments } })
  }

  order(callId: string, speakerId: string, text: string): Promise<OrderResult> {
    return this.call('/api/calls/agent/order', { body: { callId, speakerId, text } })
  }

  /** Charge one minute to whoever invited Kwami. `stop` = out of credits: leave. */
  billing(callId: string, minute: number): Promise<{ stop: boolean, reason?: string }> {
    return this.call('/api/calls/agent/billing', { body: { callId, minute } })
  }

  summary(callId: string): Promise<{ ok: boolean, skipped?: string }> {
    return this.call('/api/calls/agent/summary', { body: { callId } })
  }
}
