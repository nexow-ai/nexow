// The client end of /api/embeds/web/*: one POST helper that keeps the HTTP status,
// shared by MediaEmbed (check, server copy) and useCloudBrowser (open, release).
//
// The status is the point. A caller has to tell "you need a plan" (402) apart from
// "this deployment has no cloud browser" (503) apart from "that site didn't work"
// (400), and each leads somewhere different.

/** An HTTP failure from one of the embed routes, status kept. */
export class EmbedRouteError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'EmbedRouteError'
  }
}

export async function postEmbedJson<T>(url: string, body: Record<string, unknown>, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null) as { statusMessage?: string; message?: string } | null
    throw new EmbedRouteError(
      data?.statusMessage || data?.message || res.statusText || `HTTP ${res.status}`,
      res.status
    )
  }
  return await res.json() as T
}

/** True for the route's "this account's plan doesn't include it" refusal. */
export function isPlanRefusal(err: unknown): boolean {
  return err instanceof EmbedRouteError && err.status === 402
}

/** True for "this deployment has no cloud browser of its own". */
export function isUnconfigured(err: unknown): boolean {
  return err instanceof EmbedRouteError && err.status === 503
}
