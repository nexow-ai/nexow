import { setResponseHeader, type H3Event } from 'h3'
import { protectedResourceMetadata } from './auth'

/** RFC 9728 metadata, public and cacheable for a few minutes. Served at both the
 *  path-suffixed location (for /mcp) and the bare one, which clients probe when a
 *  401 carries no resource_metadata hint. */
export function serveProtectedResourceMetadata(event: H3Event) {
  setResponseHeader(event, 'content-type', 'application/json')
  setResponseHeader(event, 'cache-control', 'public, max-age=300')
  setResponseHeader(event, 'access-control-allow-origin', '*')
  return protectedResourceMetadata(event)
}
