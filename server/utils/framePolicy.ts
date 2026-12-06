// Does a site let itself be framed here? Its Content-Security-Policy frame-ancestors
// and X-Frame-Options, read off the response the embed check fetched (webEmbeds.ts).
import type { WebEmbedBlock } from './webEmbeds'

function frameAncestorDirectives(csp: string | null | undefined): string[][] {
  if (!csp) return []
  const directives: string[][] = []
  for (const policy of csp.split(',')) {
    for (const rawDirective of policy.split(';')) {
      const parts = rawDirective.trim().split(/\s+/).filter(Boolean)
      if ((parts[0] || '').toLowerCase() === 'frame-ancestors') directives.push(parts.slice(1))
    }
  }
  return directives
}

function originFromUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function sourceAllowsAncestor(source: string, ancestorOrigin: string, targetOrigin: string): boolean {
  const token = source.trim()
  if (!token || token === "'none'") return false
  if (token === '*') return true
  if (token === "'self'") return ancestorOrigin === targetOrigin

  const ancestor = originFromUrl(ancestorOrigin)
  if (!ancestor) return false
  const lower = token.toLowerCase()
  if (/^[a-z][a-z0-9+.-]*:$/.test(lower)) return ancestor.protocol === lower

  let scheme: string | null = null
  let hostPart = token
  const schemeMatch = token.match(/^([a-z][a-z0-9+.-]*):\/\/(.+)$/i)
  if (schemeMatch) {
    scheme = `${schemeMatch[1]!.toLowerCase()}:`
    hostPart = schemeMatch[2]!
  }
  if (scheme && ancestor.protocol !== scheme) return false

  const host = hostPart.split('/')[0]!.split(':')[0]!.toLowerCase()
  if (!host || host === '*') return true
  const ancestorHost = ancestor.hostname.toLowerCase()
  if (host.startsWith('*.')) return ancestorHost.endsWith(`.${host.slice(2)}`)
  return ancestorHost === host
}

export function detectFrameBlock(opts: {
  targetUrl: string
  finalUrl?: string
  ancestorOrigin: string
  contentSecurityPolicy?: string | null
  xFrameOptions?: string | null
}): WebEmbedBlock | null {
  const targetOrigin = new URL(opts.finalUrl || opts.targetUrl).origin
  const cspDirectives = frameAncestorDirectives(opts.contentSecurityPolicy)
  for (const sources of cspDirectives) {
    const allowed = sources.some((source) => sourceAllowsAncestor(source, opts.ancestorOrigin, targetOrigin))
    if (!allowed) {
      return {
        reason: 'frame-ancestors',
        message: 'This site blocks browser embeds with its Content Security Policy.',
        header: 'content-security-policy',
        headerValue: `frame-ancestors ${sources.join(' ')}`
      }
    }
  }

  const xfo = opts.xFrameOptions?.split(',')[0]?.trim() ?? ''
  if (!xfo) return null
  const upper = xfo.toUpperCase()
  if (upper === 'DENY') {
    return {
      reason: 'x-frame-options',
      message: 'This site blocks browser embeds with X-Frame-Options.',
      header: 'x-frame-options',
      headerValue: xfo
    }
  }
  if (upper === 'SAMEORIGIN' && opts.ancestorOrigin !== targetOrigin) {
    return {
      reason: 'x-frame-options',
      message: 'This site only allows embeds from its own origin.',
      header: 'x-frame-options',
      headerValue: xfo
    }
  }
  if (upper.startsWith('ALLOW-FROM ')) {
    const allowedOrigin = xfo.slice('ALLOW-FROM '.length).trim()
    let matches = false
    try {
      matches = new URL(allowedOrigin).origin === opts.ancestorOrigin
    } catch {
      matches = false
    }
    if (!matches) {
      return {
        reason: 'x-frame-options',
        message: 'This site only allows embeds from selected origins.',
        header: 'x-frame-options',
        headerValue: xfo
      }
    }
  }
  return null
}


function framePolicyHeaders(res: Response): { contentSecurityPolicy: string | null; xFrameOptions: string | null } {
  return {
    contentSecurityPolicy: res.headers.get('content-security-policy'),
    xFrameOptions: res.headers.get('x-frame-options')
  }
}

export function hasFramePolicySignal(res: Response): boolean {
  const { contentSecurityPolicy, xFrameOptions } = framePolicyHeaders(res)
  return !!xFrameOptions || frameAncestorDirectives(contentSecurityPolicy).length > 0
}

export function detectFrameBlockFromResponse(
  res: Response,
  targetUrl: string,
  // Passed in rather than read off `res.url`: redirects are followed by hand, so
  // the response only knows the LAST hop we asked for.
  finalUrl: string,
  ancestorOrigin: string
): WebEmbedBlock | null {
  const { contentSecurityPolicy, xFrameOptions } = framePolicyHeaders(res)
  return detectFrameBlock({
    targetUrl,
    finalUrl,
    ancestorOrigin,
    contentSecurityPolicy,
    xFrameOptions
  })
}
