// Who is calling the MCP endpoint, and how to tell a client that has no token yet
// where to get one.
//
// The authorization server is Supabase Auth's OAuth 2.1 server: Claude (or any MCP
// client) registers itself (DCR), sends the user through Supabase's /oauth/authorize,
// which hands the consent step to our /docs/oauth/consent page, and receives an ordinary
// Supabase access token that additionally carries a `client_id` claim. Nothing here
// issues or stores tokens; this module only VERIFIES them and publishes the RFC 9728
// metadata that points clients at Supabase.
//
// Because the token is a regular Supabase JWT, the database sees the caller exactly
// as it sees the browser: `auth.uid()` is the user, every RLS policy applies, and the
// "second factor required" policies (0101) apply too. Migration 0185 additionally
// keeps OAuth-client tokens away from the vault and the account-security tables.

import { createError, getRequestHeader, getRequestURL, setResponseHeader, type H3Event } from 'h3'
import { createClient, type JwtPayload, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { bearerTokenFromAuthorization } from '../widgetEmbed'

type Db = SupabaseClient<Database>

/** The scopes Supabase's OAuth server knows. They shape the ID token and UserInfo
 *  only; database access is RLS's job, so there is no point inventing finer ones. */
export const MCP_SCOPES = ['openid', 'email', 'profile'] as const

export const MCP_PATH = '/mcp'

export interface McpCaller {
  userId: string
  clientId: string
  email: string | null
  /** The verified claims, for the aal / session checks. */
  claims: JwtPayload
  /** A client RLS sees AS the caller. */
  db: Db
}

interface SupabasePublicConfig {
  public: { supabase?: { url?: string, key?: string } }
}

// realtime-js resolves a WebSocket constructor eagerly; this client is REST-only.
class NoRealtimeTransport {
  constructor() {
    throw new Error('Realtime is not available on the MCP client')
  }
}
type RealtimeTransport = NonNullable<NonNullable<Parameters<typeof createClient>[2]>['realtime']>['transport']

function supabasePublic(): { url: string, key: string } {
  const config = useRuntimeConfig() as unknown as SupabasePublicConfig
  const url = config.public.supabase?.url
  const key = config.public.supabase?.key
  if (!url || !key) throw new Error('Missing Supabase public URL or key')
  return { url: url.replace(/\/+$/, ''), key }
}

/** Supabase Auth's issuer — what our protected-resource metadata names as the
 *  authorization server, and what every accepted token's `iss` must equal. */
export function authorizationServerIssuer(): string {
  return `${supabasePublic().url}/auth/v1`
}

function anonClient(token?: string): Db {
  const { url, key } = supabasePublic()
  return createClient<Database>(url, key, {
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    auth: { detectSessionInUrl: false, persistSession: false, autoRefreshToken: false },
    realtime: { transport: NoRealtimeTransport as unknown as RealtimeTransport }
  })
}

/** The public origin this request reached (x.nexow.ai, x-stg…, x-dev…, localhost). */
export function requestOrigin(event: H3Event): string {
  return getRequestURL(event).origin
}

/** The MCP server URL exactly as a user types it into Claude. RFC 9728 requires the
 *  metadata's `resource` to equal it, path included. */
export function mcpResourceUrl(event: H3Event): string {
  return `${requestOrigin(event)}${MCP_PATH}`
}

export function protectedResourceMetadataUrl(event: H3Event): string {
  return `${requestOrigin(event)}/.well-known/oauth-protected-resource${MCP_PATH}`
}

/** RFC 9728 protected resource metadata for the MCP endpoint. */
export function protectedResourceMetadata(event: H3Event) {
  return {
    resource: mcpResourceUrl(event),
    // Claude uses only the first entry, with no fallback.
    authorization_servers: [authorizationServerIssuer()],
    bearer_methods_supported: ['header'],
    scopes_supported: [...MCP_SCOPES],
    resource_name: 'Nexow',
    resource_documentation: `${requestOrigin(event)}/docs`
  }
}

/** The 401 a client must see to start (or restart) the OAuth flow: Claude ignores
 *  WWW-Authenticate on anything but a 401. */
export function unauthorized(event: H3Event, error: 'invalid_request' | 'invalid_token', description: string): never {
  const params = [
    `resource_metadata="${protectedResourceMetadataUrl(event)}"`,
    `scope="${MCP_SCOPES.join(' ')}"`
  ]
  // RFC 6750: no error code when the request simply carried no credentials.
  if (error === 'invalid_token') params.push(`error="invalid_token"`, `error_description="${description.replace(/"/g, "'")}"`)
  setResponseHeader(event, 'www-authenticate', `Bearer ${params.join(', ')}`)
  throw createError({ statusCode: 401, statusMessage: description })
}

/** What a verified token must look like to be accepted here. Pure, for the tests. */
export function acceptedMcpClaims(claims: JwtPayload | null | undefined, issuer: string): { ok: true, userId: string, clientId: string } | { ok: false, reason: string } {
  if (!claims?.sub) return { ok: false, reason: 'Token has no subject' }
  if (claims.iss !== issuer) return { ok: false, reason: 'Token was not issued by Nexow' }
  const aud = claims.aud
  if (aud !== 'authenticated' && !(Array.isArray(aud) && aud.includes('authenticated'))) {
    return { ok: false, reason: 'Token audience is not a signed-in user' }
  }
  if ((claims as { role?: unknown }).role !== 'authenticated') return { ok: false, reason: 'Token is not a user token' }
  // Only tokens minted by the OAuth flow are accepted. A browser session token works
  // against the API anyway, but this endpoint is the connector surface: requiring the
  // claim keeps "which app did this" answerable for every call, and keeps a leaked
  // app session from being replayed here under no client's name.
  const clientId = (claims as { client_id?: unknown }).client_id
  if (typeof clientId !== 'string' || !clientId) return { ok: false, reason: 'Token was not issued to a connected app' }
  return { ok: true, userId: claims.sub, clientId }
}

/**
 * Verify the request's Bearer token (signature via Supabase's JWKS, then the claims
 * above) and return the caller with an RLS client bound to that token. Throws a 401
 * carrying WWW-Authenticate otherwise.
 */
export async function requireMcpCaller(event: H3Event): Promise<McpCaller> {
  const token = bearerTokenFromAuthorization(getRequestHeader(event, 'authorization'))
  if (!token) unauthorized(event, 'invalid_request', 'Sign in to Nexow to use this connector')

  // getClaims THROWS on a token it cannot even decode (rather than returning an
  // error), so both shapes of failure land on the same 401.
  let claims: JwtPayload | null = null
  try {
    const { data, error } = await anonClient().auth.getClaims(token)
    if (!error && data?.claims) claims = data.claims as JwtPayload
  } catch {
    claims = null
  }
  if (!claims) unauthorized(event, 'invalid_token', 'The access token is invalid or expired')
  const verdict = acceptedMcpClaims(claims, authorizationServerIssuer())
  if (!verdict.ok) unauthorized(event, 'invalid_token', verdict.reason)

  return {
    userId: verdict.userId,
    clientId: verdict.clientId,
    email: typeof claims.email === 'string' ? claims.email : null,
    claims,
    db: anonClient(token)
  }
}
