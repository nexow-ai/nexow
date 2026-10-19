// worker_thread entry for the node engine (`nuxt dev`, vitest): the Node stand-in for
// what Cloudflare gives a user Worker for free.
//
// On Workers for Platforms the platform supplies three things around the prelude:
// the `env` bindings (secrets + WA_* + the NEXOW service binding), an outbound
// Worker that refuses undeclared egress, and an isolate the dispatcher can cut off.
// This shim recreates each in a thread: `env` comes in through workerData,
// `env.NEXOW.fetch` is rewritten onto the dev origin's `_wa/*` routes, `globalThis.fetch`
// is wrapped with the same egress check the outbound Worker applies (so backend code
// calling `fetch` directly — not just `ctx.http` — is held to the manifest), and the
// parent thread terminates the Worker on deadline.
//
// This file is the ONLY prelude module allowed to import `node:*`: it never ships
// to Cloudflare. It is materialised beside index.mjs/ctx.mjs so the relative imports
// resolve in the temp dir exactly as they do in the upload.

import { parentPort, workerData } from 'node:worker_threads'
import { checkEgress } from './ctx.mjs'
import prelude from './index.mjs'

const { env = {}, nexowOrigin, request: wire, egressHosts = [] } = workerData ?? {}
const realFetch = globalThis.fetch

async function forwardToNexow(req) {
  const url = new URL(req.url)
  const method = req.method || 'POST'
  const body = method === 'GET' || method === 'HEAD' ? undefined : await req.text()
  return realFetch(String(nexowOrigin).replace(/\/$/, '') + url.pathname + url.search, {
    method,
    headers: req.headers,
    body
  })
}

globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url
  const verdict = checkEgress(url, egressHosts)
  if (!verdict.ok) throw new Error(`egress refused: ${verdict.reason}`)
  return realFetch(input, init)
}

async function main() {
  const request = new Request(wire.url, {
    method: wire.method,
    headers: wire.headers,
    body: wire.method === 'GET' || wire.method === 'HEAD' ? undefined : wire.body
  })
  const res = await prelude.fetch(request, { ...env, NEXOW: { fetch: forwardToNexow } })
  return res.json()
}

main()
  .then((envelope) => parentPort.postMessage(envelope))
  .catch((err) => parentPort.postMessage({
    ok: false,
    error: { message: String(err?.message ?? err), stack: typeof err?.stack === 'string' ? err.stack : undefined },
    logs: [],
    usage: { waCalls: 0, wallMs: 0 }
  }))
