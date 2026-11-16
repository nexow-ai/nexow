// LiveKit, the SFU that carries room live sessions' media — the server's two jobs:
//
//   - mint the short-lived JOIN TOKEN a browser connects with (the host's may publish, a
//     viewer's may only subscribe), and
//   - close the LiveKit room when the host ends, so every viewer drops at once.
//
// Hand-rolled, not livekit-server-sdk: a token is a JWT (HS256, the API secret) carrying a
// `video` grant, and closing a room is one Twirp call — `jose` (already a dependency) and
// fetch cover both, nothing Node-only reaches the Worker, and no SDK lands in the bundle.
// Claim names follow LiveKit's token format (docs.livekit.io, "Tokens & grants").

import type { H3Event } from 'h3'
import { SignJWT } from 'jose'
import { readEventEnv } from './runtimeEnv'

export interface LiveKitConfig {
  /** wss://<project>.livekit.cloud */
  url: string
  apiKey: string
  apiSecret: string
}

/**
 * The configured LiveKit project, or null when the feature is not set up on this deploy.
 * Read from the request's env like the other provider keys (Worker secrets at runtime,
 * process.env in dev — see readEventEnv): NUXT_PUBLIC_LIVEKIT_URL, NUXT_LIVEKIT_API_KEY,
 * NUXT_LIVEKIT_API_SECRET.
 */
export function liveKitConfig(event: H3Event): LiveKitConfig | null {
  const url = (readEventEnv(event, 'NUXT_PUBLIC_LIVEKIT_URL') ?? '').trim()
  const apiKey = (readEventEnv(event, 'NUXT_LIVEKIT_API_KEY') ?? '').trim()
  const apiSecret = (readEventEnv(event, 'NUXT_LIVEKIT_API_SECRET') ?? '').trim()
  if (!url || !apiKey || !apiSecret) return null
  if (!/^wss?:\/\//.test(url) && !/^https?:\/\//.test(url)) return null
  return { url, apiKey, apiSecret }
}

/** One LiveKit room per SESSION, so a viewer holding an old token can't join the next one. */
export function liveKitRoomName(roomId: string, sessionId: string): string {
  return `nexow-room-${roomId}-${sessionId}`
}

/** One LiveKit room per CALL (DM or group), named by the call id. */
export function liveKitCallName(callId: string): string {
  return `nexow-call-${callId}`
}

export interface LiveKitTokenInput {
  /** The participant's identity (our user id). */
  identity: string
  /** Display name. */
  name?: string
  room: string
  /** The host publishes; viewers only subscribe. */
  canPublish: boolean
  /** Invisible to the other participants: viewers don't see (or get updates about) each
   *  other, so an audience of N costs N, not N², and the count comes from the server. */
  hidden?: boolean
  /** Only these sources may be published (a co-host: camera and mic, never the screen). */
  canPublishSources?: ('camera' | 'microphone' | 'screen_share' | 'screen_share_audio')[]
  /** Calls: participants talk to each other, and Kwami's agent signals over the data channel. */
  canPublishData?: boolean
  /** Dispatch a named agent into the room when the participant connects (Kwami in a call).
   *  Becomes the token's roomConfig.agents; `metadata` reaches the agent as job metadata. */
  dispatchAgent?: { name: string, metadata?: string }
  /** Seconds the token is valid for joining. */
  ttlSeconds: number
}

/** The claims a join token carries — pure, so the grants are tested without signing. */
export function liveKitClaims(input: LiveKitTokenInput): Record<string, unknown> {
  return {
    name: input.name ?? input.identity,
    ...(input.dispatchAgent
      ? { roomConfig: { agents: [{ agentName: input.dispatchAgent.name, ...(input.dispatchAgent.metadata ? { metadata: input.dispatchAgent.metadata } : {}) }] } }
      : {}),
    video: {
      room: input.room,
      roomJoin: true,
      canSubscribe: true,
      canPublish: input.canPublish,
      // Chat stays in Nexow's own room thread; nothing rides LiveKit's data channel
      // (unless a call asks for it).
      canPublishData: input.canPublishData === true,
      // A viewer can't rename itself or set metadata the host would trust.
      canUpdateOwnMetadata: false,
      ...(input.hidden ? { hidden: true } : {}),
      ...(input.canPublish && input.canPublishSources ? { canPublishSources: input.canPublishSources } : {})
    }
  }
}

async function sign(claims: Record<string, unknown>, subject: string, ttlSeconds: number, cfg: LiveKitConfig): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(cfg.apiKey)
    .setSubject(subject)
    .setNotBefore(now - 5)
    .setExpirationTime(now + ttlSeconds)
    .setJti(`${subject}-${now}`)
    .sign(new TextEncoder().encode(cfg.apiSecret))
}

/** A join token for `input`. */
export function liveKitToken(input: LiveKitTokenInput, cfg: LiveKitConfig): Promise<string> {
  return sign(liveKitClaims(input), input.identity, input.ttlSeconds, cfg)
}

/** The project's HTTP origin (the Twirp API) from its websocket URL. */
export function liveKitHttpOrigin(url: string): string {
  return url.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/+$/, '')
}

/**
 * Close a LiveKit room: every participant is disconnected (viewers see "the live ended").
 * Best-effort — the room also closes itself once empty — so it never throws.
 */
export async function deleteLiveKitRoom(room: string, cfg: LiveKitConfig, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const token = await sign({ video: { roomCreate: true } }, 'nexow-server', 60, cfg)
    const res = await fetchImpl(`${liveKitHttpOrigin(cfg.url)}/twirp/livekit.RoomService/DeleteRoom`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ room })
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Drop one participant from a LiveKit room (a co-host taken off the stage). Best-effort, like
 * deleteLiveKitRoom: their token stops mattering once the stage row says so, this just makes
 * it immediate.
 */
export async function removeLiveKitParticipant(room: string, identity: string, cfg: LiveKitConfig, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const token = await sign({ video: { roomAdmin: true, room } }, 'nexow-server', 60, cfg)
    const res = await fetchImpl(`${liveKitHttpOrigin(cfg.url)}/twirp/livekit.RoomService/RemoveParticipant`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ room, identity })
    })
    return res.ok
  } catch {
    return false
  }
}

async function twirp(service: string, method: string, grant: Record<string, unknown>, body: unknown, cfg: LiveKitConfig, fetchImpl: typeof fetch): Promise<boolean> {
  try {
    const token = await sign({ video: grant }, 'nexow-server', 60, cfg)
    const res = await fetchImpl(`${liveKitHttpOrigin(cfg.url)}/twirp/livekit.${service}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Dispatch a named agent (Kwami) into a LiveKit room that is already running — the call is
 * live and someone just asked for Kwami. `metadata` reaches the agent as its job metadata.
 * Best-effort: false means the dispatch did not land.
 */
export function dispatchLiveKitAgent(room: string, agentName: string, metadata: string, cfg: LiveKitConfig, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  return twirp('AgentDispatchService', 'CreateDispatch', { roomAdmin: true, room }, { room, agent_name: agentName, metadata }, cfg, fetchImpl)
}

/**
 * Send a small JSON message to everyone in a room over LiveKit's data channel (the agent
 * listens on `topic`): how a mode change (talk, notes, silent) or "leave" reaches Kwami.
 */
export function sendLiveKitData(room: string, topic: string, payload: unknown, cfg: LiveKitConfig, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const bytes = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(payload))))
  return twirp('RoomService', 'SendData', { roomAdmin: true, room }, { room, data: bytes, kind: 'RELIABLE', topic }, cfg, fetchImpl)
}
