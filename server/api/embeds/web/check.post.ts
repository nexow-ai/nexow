// Can this page be framed here? Read from the site's own headers, before an embed is
// attempted — and, for a site anyone has checked before, from the shared site list.
//
// The list (web_embed_sites, server/utils/webBrowserMemory.ts) is what lets a widget
// on a site known to refuse framing start in the cloud browser at once instead of
// mounting an iframe that can only fail. A host on record as `blocked` is answered
// from the list without touching the site (`known: true`), and re-verified in the
// background once its verdict is a day old, so the list corrects itself. Every live
// check teaches the list, whoever asked: the verdict is this server's own reading of
// the site's headers, so a caller can't put anything into it but the truth.
//
// Deliberately unauthenticated and unpriced: it runs before an embed is even
// attempted, and it only ever answers with headers-shaped metadata.

import { createError, defineEventHandler, getRequestHeader, readBody, setResponseHeader, type H3Event } from 'h3'
import { checkWebEmbed, normalizeWebEmbedUrl, type WebEmbedCheckResult } from '../../../utils/webEmbeds'
import {
  afterResponse,
  readSitePolicy,
  recordSiteCheck,
  siteHost,
  SITE_BLOCK_TTL_MS,
  SITE_RECHECK_AFTER_MS,
  type SiteVerdict
} from '../../../utils/webBrowserMemory'

interface Body {
  url?: string
}

type CheckAnswer = WebEmbedCheckResult & {
  /** What the shared list now says about the whole host, when it says anything. */
  hostVerdict?: SiteVerdict
  /** True when the answer came from the list rather than from asking the site. */
  known?: true
}

function requestOrigin(event: H3Event): string {
  const origin = getRequestHeader(event, 'origin')
  if (origin) return origin
  const host = getRequestHeader(event, 'x-forwarded-host') || getRequestHeader(event, 'host') || 'localhost'
  const proto = getRequestHeader(event, 'x-forwarded-proto') || (host.startsWith('localhost') ? 'http' : 'https')
  return `${proto}://${host}`
}

export default defineEventHandler(async (event): Promise<CheckAnswer> => {
  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    const url = normalizeWebEmbedUrl(body?.url)
    const host = siteHost(url)
    const origin = requestOrigin(event)
    const policy = await readSitePolicy(host)
    const age = policy?.checkedAt == null ? Number.POSITIVE_INFINITY : Date.now() - policy.checkedAt

    if (policy?.verdict === 'blocked' && policy.block && age < SITE_BLOCK_TTL_MS) {
      if (age > SITE_RECHECK_AFTER_MS) {
        await afterResponse(event, async () => recordSiteCheck(host, await checkWebEmbed(url.toString(), origin), policy))
      }
      return {
        url: url.toString(),
        finalUrl: url.toString(),
        embeddable: false,
        block: policy.block,
        hostVerdict: 'blocked',
        known: true
      }
    }

    const result = await checkWebEmbed(url.toString(), origin)
    const hostVerdict = await recordSiteCheck(host, result, policy)
    return hostVerdict ? { ...result, hostVerdict } : result
  } catch (err) {
    throw createError({
      statusCode: 400,
      statusMessage: err instanceof Error ? err.message : 'Invalid web embed URL'
    })
  }
})
