// Server-only helpers for the Interactive Brokers Client Portal Web API proxy.
//
// IB's Client Portal Gateway is a small Java process the user runs on their OWN
// machine; it exposes the REST API at https://localhost:5000/v1/api and holds the
// authenticated brokerage session (the user logs in through its web UI). Two
// consequences shape this proxy, both handled here:
//   1. The gateway serves a SELF-SIGNED certificate, which Node's fetch rejects by
//      default — so we dispatch through an undici Agent with TLS verification off
//      (acceptable: the target is the user's own loopback gateway, not the public
//      internet). The agent is module-scoped so the pool is reused.
//   2. The base URL comes from the client (the stored connection), so we restrict
//      it to LOOPBACK hosts to keep this from becoming an SSRF gadget that fetches
//      arbitrary internal URLs.
// This is why IB is "local" but NOT a browser-direct/CORS venue (see
// docs/browser-direct-connectors.md): there is no public host to call.

import { Agent } from 'undici'

/** Shared dispatcher that tolerates the gateway's self-signed localhost cert. */
export const ibGatewayAgent = new Agent({ connect: { rejectUnauthorized: false } })

/** True for hosts that resolve to the local machine — the only place a user's IB
 *  Client Portal Gateway can run. Anything else is rejected so the proxy can't be
 *  pointed at arbitrary internal services. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '') // strip IPv6 brackets
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  if (h === '::1' || h === '0.0.0.0') return true
  if (h === '127.0.0.1') return true
  // Any 127.x.x.x address is loopback.
  return /^127(\.\d{1,3}){3}$/.test(h)
}

/** Validate + normalize a user-supplied gateway base URL. Returns the trimmed base
 *  (no trailing slash) or throws a human-readable Error. */
export function normalizeGatewayBase(raw: string | undefined): string {
  const base = (raw ?? '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('Missing IB Client Portal Gateway URL')
  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new Error('Invalid IB Client Portal Gateway URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('IB gateway URL must be http(s)')
  }
  if (!isLoopbackHost(url.hostname)) {
    throw new Error('IB gateway URL must point at a local gateway (localhost / 127.0.0.1)')
  }
  return base
}
