// Google OAuth for the user-facing Fast Connectors: Gmail, Google Calendar and the
// read-only Google pack (Docs, Slides, Tasks, Contacts, YouTube Studio, Analytics,
// Search Console — proxied by server/api/connections/google.post.ts).
//
// Distinct from googleAuth.ts (service-account JWTs for BigQuery/Sheets): this is
// the authorization-code flow with a NEXOW-OWNED Google client, so a user connects
// with one click instead of pasting keys. The code exchange, token storage and
// refresh are all server-side; tokens are AES-GCM ciphertext in `google_accounts`
// and never reach the browser. No SDK — plain REST, like every Google call here.
//
// Ported from LexDictum's server/utils/google.ts, minus its Supabase `login` mode
// and with tokens encrypted at rest.

import { randomBytes } from 'node:crypto'
import { createError, deleteCookie, getCookie, getQuery, getRequestURL, sendRedirect, setCookie, setHeader, type H3Event } from 'h3'
import { requireUserId } from './requestUser'
import { serviceRoleClient } from './supabaseService'
import { decryptSecret, encryptSecret } from './secretBox'
import { readEventEnv } from './runtimeEnv'

export type GoogleService =
  | 'calendar'
  | 'gmail'
  | 'docs'
  | 'slides'
  | 'tasks'
  | 'contacts'
  | 'youtube'
  | 'analytics'
  | 'search_console'

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events'
// Gmail scopes are RESTRICTED: until Google's verification + CASA assessment pass,
// users see the "unverified app" screen and the project is capped at 100 users.
const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send'
// The read-only pack uses SENSITIVE scopes only (none is on Google's restricted list),
// so Google's standard app verification applies but no CASA assessment. Drive
// (drive.readonly / drive.metadata.readonly), Fit and Health are restricted and
// deliberately not offered.
const scope = (name: string) => `https://www.googleapis.com/auth/${name}`

/** The scopes each service needs. A connect succeeds only if ALL of them are granted
 *  (the consent screen lets people untick boxes — a reply would then fail later). */
export const SERVICE_SCOPES: Record<GoogleService, string[]> = {
  calendar: [CALENDAR_SCOPE],
  gmail: [GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE],
  docs: [scope('documents.readonly')],
  slides: [scope('presentations.readonly')],
  tasks: [scope('tasks.readonly')],
  contacts: [scope('contacts.readonly')],
  youtube: [scope('youtube.readonly'), scope('yt-analytics.readonly')],
  analytics: [scope('analytics.readonly')],
  search_console: [scope('webmasters.readonly')]
}

/** How each service is named in a "connect … to continue" message. */
export const SERVICE_LABEL: Record<GoogleService, string> = {
  calendar: 'Google Calendar',
  gmail: 'Gmail',
  docs: 'Google Docs',
  slides: 'Google Slides',
  tasks: 'Google Tasks',
  contacts: 'Google Contacts',
  youtube: 'YouTube Studio',
  analytics: 'Google Analytics',
  search_console: 'Google Search Console'
}

export const GOOGLE_COOKIES = ['google_oauth_state', 'google_oauth_service', 'google_oauth_to'] as const

interface TokenResponse {
  access_token: string
  expires_in: number
  refresh_token?: string
}

export function parseService(value: unknown): GoogleService | null {
  const v = Array.isArray(value) ? value[0] : value
  return typeof v === 'string' && Object.hasOwn(SERVICE_SCOPES, v) ? (v as GoogleService) : null
}

function googleClient(event: H3Event): { id: string; secret: string } {
  const rc = useRuntimeConfig(event) as unknown as { googleClientId?: string; googleClientSecret?: string }
  const id = readEventEnv(event, 'NUXT_GOOGLE_CLIENT_ID') || rc.googleClientId || ''
  const secret = readEventEnv(event, 'NUXT_GOOGLE_CLIENT_SECRET') || rc.googleClientSecret || ''
  if (!id || !secret) throw createError({ statusCode: 503, statusMessage: 'Google sign-in is not configured on this deployment' })
  return { id, secret }
}

/** Google needs an EXACT registered redirect URI, so previews that are not
 *  registered cannot complete the flow (documented in the connector brief). */
export function googleRedirectUri(event: H3Event): string {
  return `${getRequestURL(event).origin}/api/google/callback`
}

export function googleCookieOptions(event: H3Event) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: getRequestURL(event).protocol === 'https:',
    maxAge: 600,
    path: '/api/google'
  }
}

/** A same-origin path to come back to, or null. Browsers drop tabs/newlines from
 *  URLs and read "\" as "/", so "/\t/evil.com" would become "//evil.com". */
export function safeReturnPath(to: unknown): string | null {
  if (typeof to !== 'string' || !to.startsWith('/') || /[\s\\]/.test(to) || [...to].some((c) => c < ' ' || c === '\x7F')) return null
  const base = 'https://nexow.invalid'
  try {
    const url = new URL(to, base)
    return url.origin === base ? `${url.pathname}${url.search}${url.hash}` : null
  } catch {
    return null
  }
}

/** Starts the consent screen for one service. */
export function beginGoogleOAuth(event: H3Event, service: GoogleService) {
  setHeader(event, 'cache-control', 'private, no-store')
  const { id } = googleClient(event)
  const state = randomBytes(16).toString('hex')
  const cookie = googleCookieOptions(event)
  setCookie(event, 'google_oauth_state', state, cookie)
  setCookie(event, 'google_oauth_service', service, cookie)
  const to = safeReturnPath(getQuery(event).to)
  if (to) setCookie(event, 'google_oauth_to', to, cookie)

  const params = new URLSearchParams({
    client_id: id,
    redirect_uri: googleRedirectUri(event),
    response_type: 'code',
    scope: ['openid', 'email', ...SERVICE_SCOPES[service]].join(' '),
    state,
    // Always ask for consent so Google returns a refresh token; include what was
    // granted before so connecting Gmail keeps Calendar (and vice versa).
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true'
  })
  return sendRedirect(event, `https://accounts.google.com/o/oauth2/v2/auth?${params}`)
}

export function clearGoogleCookies(event: H3Event) {
  const cookie = googleCookieOptions(event)
  for (const name of GOOGLE_COOKIES) deleteCookie(event, name, cookie)
}

export function readGoogleCookies(event: H3Event) {
  return {
    state: getCookie(event, 'google_oauth_state'),
    service: parseService(getCookie(event, 'google_oauth_service')),
    to: safeReturnPath(getCookie(event, 'google_oauth_to'))
  }
}

export function googleToken(event: H3Event, body: Record<string, string>): Promise<TokenResponse> {
  const { id, secret } = googleClient(event)
  return $fetch<TokenResponse>('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: id, client_secret: secret, ...body })
  })
}

/** Google's tokeninfo for a fresh access token: who it is and what was granted. */
export function googleTokenInfo(accessToken: string) {
  return $fetch<{ email: string; scope: string }>('https://oauth2.googleapis.com/tokeninfo', {
    query: { access_token: accessToken }
  })
}

export function hasScopes(granted: string[], service: GoogleService): boolean {
  return SERVICE_SCOPES[service].every((s) => granted.includes(s))
}

export function requireGoogleUser(event: H3Event): Promise<string> {
  return requireUserId(event, 'Sign in to connect Google')
}

export async function saveGoogleAccount(
  event: H3Event,
  userId: string,
  input: { email: string; scopes: string[]; refreshToken: string; accessToken: string; expiresIn: number }
) {
  const [refresh, access] = await Promise.all([encryptSecret(input.refreshToken, event), encryptSecret(input.accessToken, event)])
  const { error } = await serviceRoleClient().from('google_accounts').upsert({
    user_id: userId,
    email: input.email,
    scopes: input.scopes,
    refresh_ct: refresh.ciphertext,
    refresh_iv: refresh.iv,
    access_ct: access.ciphertext,
    access_iv: access.iv,
    expires_at: new Date(Date.now() + input.expiresIn * 1000).toISOString(),
    updated_at: new Date().toISOString()
  })
  if (error) throw error
}

export async function googleStatus(event: H3Event, userId: string) {
  const { data } = await serviceRoleClient().from('google_accounts').select('email, scopes').eq('user_id', userId).maybeSingle()
  const scopes = (data?.scopes as string[] | undefined) ?? []
  return {
    connected: !!data,
    email: data?.email ?? null,
    ...(Object.fromEntries(
      (Object.keys(SERVICE_SCOPES) as GoogleService[]).map((s) => [s, hasScopes(scopes, s)])
    ) as Record<GoogleService, boolean>)
  }
}

/** A valid access token for `userId`, refreshed when about to expire. One lookup
 *  and at most one refresh per request, even when Google calls run in parallel. */
export function googleAccessToken(event: H3Event, userId: string, service: GoogleService): Promise<string> {
  const ctx = event.context as { googleToken?: Promise<string> }
  ctx.googleToken ??= loadAccessToken(event, userId, service)
  return ctx.googleToken
}

async function loadAccessToken(event: H3Event, userId: string, service: GoogleService): Promise<string> {
  const db = serviceRoleClient()
  const { data: account } = await db.from('google_accounts').select('*').eq('user_id', userId).maybeSingle()
  if (!account) throw createError({ statusCode: 412, statusMessage: 'Google account not connected' })
  if (!hasScopes((account.scopes as string[]) ?? [], service)) {
    throw createError({ statusCode: 412, statusMessage: `Connect ${SERVICE_LABEL[service]} to continue` })
  }

  if (account.access_ct && account.access_iv && account.expires_at && Date.parse(account.expires_at) > Date.now() + 60_000) {
    return decryptSecret(account.access_ct, account.access_iv, event)
  }

  const refreshToken = await decryptSecret(account.refresh_ct, account.refresh_iv, event)
  let token: TokenResponse
  try {
    token = await googleToken(event, { grant_type: 'refresh_token', refresh_token: refreshToken })
  } catch (error) {
    // Only a revoked/expired grant drops the link (the UI then asks to reconnect);
    // a network error or Google being down is retried on the next request.
    if ((error as { data?: { error?: string } }).data?.error !== 'invalid_grant') {
      throw createError({ statusCode: 502, statusMessage: 'Google is not responding, try again' })
    }
    await db.from('google_accounts').delete().eq('user_id', userId)
    throw createError({ statusCode: 412, statusMessage: 'Reconnect your Google account' })
  }
  const access = await encryptSecret(token.access_token, event)
  await db.from('google_accounts').update({
    access_ct: access.ciphertext,
    access_iv: access.iv,
    expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
    updated_at: new Date().toISOString()
  }).eq('user_id', userId)
  return token.access_token
}

/** An authenticated Google REST call. Surfaces Google's own message; a rejected
 *  token means the link must be redone (412). */
export async function googleFetch<T>(
  event: H3Event,
  userId: string,
  service: GoogleService,
  url: string,
  options: Record<string, unknown> = {}
): Promise<T> {
  const token = await googleAccessToken(event, userId, service)
  try {
    return await ($fetch as (u: string, o: unknown) => Promise<T>)(url, {
      ...options,
      headers: { ...(options.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` }
    })
  } catch (e) {
    const err = e as { statusCode?: number; data?: { error?: { message?: string } } }
    if (err.statusCode === 401) throw createError({ statusCode: 412, statusMessage: 'Reconnect your Google account' })
    throw createError({ statusCode: err.statusCode ?? 502, statusMessage: err.data?.error?.message ?? 'Google error' })
  }
}

/** Revokes the grant (best effort — it may already be gone) and forgets the account. */
export async function forgetGoogleAccount(event: H3Event, userId: string) {
  const db = serviceRoleClient()
  const { data } = await db.from('google_accounts').select('refresh_ct, refresh_iv').eq('user_id', userId).maybeSingle()
  if (!data) return
  try {
    const refresh = await decryptSecret(data.refresh_ct, data.refresh_iv, event)
    await $fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', query: { token: refresh } })
  } catch {
    // best effort
  }
  await db.from('google_accounts').delete().eq('user_id', userId)
}
