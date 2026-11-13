// The server's own unexpected errors, recorded as anonymous error reports (kind 'server').
//
// Nitro calls the `error` hook for every error a request handler throws — 4xx included, since h3
// turns a validation failure into a thrown error too. Only faults are recorded: status 500 and up
// (a raw exception always is one). Each becomes one `error_events` row through the same allow-list
// as the browser's reports (server/utils/errorSample.ts): the status, the method and the route
// SHAPE (ids replaced by `:id`, no query string), the scrubbed message, and frames reduced to
// `file:line:col`. Never the caller's address, headers, body or account.
//
// Fire-and-forget: the hook returns the insert's promise, which Nitro hands to `waitUntil` (so a
// Worker finishes it after the response) without the response ever waiting on it. It never throws,
// honours NEXOW_ERRORS=0, stays silent while the table is missing (deploys ship before
// migrations), and is braked per isolate so a database outage — when every request fails — is not
// answered with a write per failure to the database that is failing.
//
// Errors with no request behind them (a plugin failing at startup) are skipped: without an event
// there is no reliable way to read the kill switch on Workers.

import type { H3Event } from 'h3'
import { createServerErrorThrottle, serverErrorRow } from '../utils/errorSample'
import { storeErrorEvents } from '../utils/errorStore'
import { readBoolEnvDefault } from '../utils/runtimeEnv'

function buildString(): string {
  try {
    const v = (useRuntimeConfig().public as { appVersion?: unknown }).appVersion
    return String(v ?? '').replace(/[^0-9A-Za-z.+_-]/g, '').slice(0, 40) || 'unknown'
  } catch {
    return 'unknown'
  }
}

export default defineNitroPlugin((nitroApp) => {
  const throttle = createServerErrorThrottle()

  nitroApp.hooks.hook('error', (error, context) => {
    try {
      const event = (context as { event?: H3Event } | undefined)?.event
      if (!event) return
      if (!readBoolEnvDefault(event, 'NEXOW_ERRORS', true)) return
      const build = buildString()
      const row = serverErrorRow(error, { method: event.method, path: event.path, build })
      if (!row || !throttle.admit(row.fingerprint, Date.now())) return
      return storeErrorEvents([row], build)
    } catch {
      // Recording an error must never become another one.
    }
  })
})
