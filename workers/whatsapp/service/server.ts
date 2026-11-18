// The container's HTTP face: ONE route, POST /op, behind a shared secret, plus GET /health.
// Only the Nexow server calls it (through the Cloudflare Worker in ../worker). It holds
// the sockets; chat/message READS never come here — Nexow reads the tables directly.

import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { closeAll, initSockets, linkState, logout, reconnectAll, requestLink, sendText } from './socket.ts'

const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const secret = process.env.WHATSAPP_WORKER_SECRET
if (!url || !key || !secret) {
  console.error('[whatsapp] SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and WHATSAPP_WORKER_SECRET are required')
  process.exit(1)
}
initSockets(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }))

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WA_ID = /^[\d-]{5,40}$/

export function sameSecret(given: string | undefined, expected: string): boolean {
  if (!given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function readJson(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 64 * 1024) throw Object.assign(new Error('Body too large'), { status: 413 })
    chunks.push(c as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 })
  }
}

async function handle(body: Record<string, unknown>): Promise<unknown> {
  const userId = body.userId
  if (typeof userId !== 'string' || !UUID.test(userId)) throw Object.assign(new Error('Invalid userId'), { status: 400 })
  switch (body.op) {
    case 'start': return requestLink(userId)
    case 'status': return linkState(userId)
    case 'logout': await logout(userId); return { ok: true }
    case 'send': {
      const { waId, text } = body
      if (typeof waId !== 'string' || !WA_ID.test(waId)) throw Object.assign(new Error('Invalid chat'), { status: 400 })
      if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw Object.assign(new Error('Invalid text'), { status: 400 })
      return sendText(userId, waId, text)
    }
    default: throw Object.assign(new Error('Unknown op'), { status: 400 })
  }
}

const server = createServer(async (req, res) => {
  const send = (status: number, data: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(data))
  }
  try {
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true })
    if (req.method !== 'POST' || req.url !== '/op') return send(404, { error: 'Not found' })
    if (!sameSecret(req.headers['x-worker-secret'] as string | undefined, secret)) return send(403, { error: 'Forbidden' })
    send(200, await handle(await readJson(req)))
  } catch (e) {
    const err = e as { status?: number; message?: string }
    if (!err.status) console.error('[whatsapp] op failed', e)
    send(err.status ?? 500, { error: err.status ? err.message : 'Internal error' })
  }
})

const port = Number(process.env.PORT ?? 3000)
server.listen(port, '0.0.0.0', () => {
  console.log(`[whatsapp] worker listening on :${port}`)
  if (process.env.WHATSAPP_AUTOCONNECT !== 'false') reconnectAll().catch((e) => console.error('[whatsapp] reconnect failed', e))
})

// A rollout: end sockets without unlinking and release leases so the next process starts at once.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => { closeAll().finally(() => process.exit(0)) })
}
