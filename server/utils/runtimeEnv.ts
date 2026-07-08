// Reliable env access across the runtimes this app runs in.
//
// On Cloudflare Workers the dashboard Variables + Secrets are delivered as a
// request-scoped binding (event.context.cloudflare.env, set by Nitro's cloudflare
// preset from the worker `env` argument) and are NOT reliably mirrored onto
// process.env — bare `process.env.FOO` reads empty there. The dev server, plain
// Node and Vitest expose them on process.env instead. So read the Workers binding
// first, then fall back to process.env. This keeps the `NEXOW_*` ops flags and any
// other non-runtimeConfig env working on Workers with no rename.

import type { H3Event } from 'h3'

/** The request-scoped Cloudflare env bag, when running on the Workers preset. */
function cloudflareEnv(event: H3Event): Record<string, unknown> | undefined {
  return (event.context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env
}

/** Read an env var, preferring the Cloudflare Workers binding over process.env.
 *  Returns undefined when unset or empty on both sources. */
export function readEventEnv(event: H3Event, name: string): string | undefined {
  const fromCf = cloudflareEnv(event)?.[name]
  if (typeof fromCf === 'string' && fromCf.length > 0) return fromCf
  const fromProc = process.env[name]
  return fromProc && fromProc.length > 0 ? fromProc : undefined
}

/** Parse a positive integer env var; returns `fallback` when unset/invalid. */
export function readIntEnv(event: H3Event, name: string, fallback: number): number {
  const raw = readEventEnv(event, name)
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** Truthy-flag env var (`1`/`true`/`yes`, case-insensitive). */
export function readBoolEnv(event: H3Event, name: string): boolean {
  return ['1', 'true', 'yes'].includes((readEventEnv(event, name) || '').trim().toLowerCase())
}
