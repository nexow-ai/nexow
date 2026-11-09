import type { SupabaseClient } from '@supabase/supabase-js'
import { createError, getQuery, setHeader, type H3Event } from 'h3'
import { serverSupabaseClient } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { widgetAppIconPath, widgetAppPath } from '~/widgets/pwa/contract'
import type { WidgetPwaIdentity } from '~/widgets/pwa/identity'
import { assertSafeWidgetId, readWidgetAppIdentity, readWidgetEmbed, type WidgetEmbedPayload } from './widgetEmbed'
import { cloudSecretsConfigured, hmacWithSecretsKey } from './secretBox'
import { requestUserClaims } from './requestUser'
import { secondFactorHidesRows } from './sessionAal'
import { serviceRoleClient } from './supabaseService'

type Db = SupabaseClient<Database>

const MANIFEST_PURPOSE = 'widget-app-manifest:v1'

export interface WidgetAppPayload extends WidgetEmbedPayload {
  /** Signed, so the manifest needs no cookie. Null when signing isn't configured, in which
   *  case the widget still runs and just can't be installed. */
  manifestUrl: string | null
  /** The owner's theme settings, the JSON string the dashboard keeps under this key: an app
   *  on this host has no settings of its own, and should look like the widget they know. */
  appearance?: string
}

const MAX_APPEARANCE_CHARS = 128_000

/** Best effort: a missing theme costs a nicer first frame, never the launch. */
async function readWidgetAppAppearance(
  db: Awaited<ReturnType<typeof serverSupabaseClient<Database>>>,
  userId: string
): Promise<Pick<WidgetAppPayload, 'appearance'>> {
  try {
    const { data } = await db.from('user_docs').select('data').eq('user_id', userId).eq('collection', 'settings').eq('doc_id', 'nexow-appearance').eq('deleted', false).maybeSingle()
    const appearance = (data?.data as { v?: unknown } | null | undefined)?.v
    return typeof appearance === 'string' && appearance.length <= MAX_APPEARANCE_CHARS ? { appearance } : {}
  } catch {
    return {}
  }
}

/**
 * A URL that lets the manifest route show this widget's name and icon without a session.
 *
 * Why not a cookie: browsers fetch manifests on their own schedule, and iOS Home Screen apps
 * don't share Safari's cookies, so a manifest behind a session may simply not load. The
 * signature grants only that one head-only read, and the name and icon are the fields the OS
 * shows anyone looking at the device anyway.
 */
export async function widgetAppManifestUrl(event: H3Event, userId: string, widgetId: string): Promise<string | null> {
  if (!cloudSecretsConfigured(event)) return null
  const sig = await hmacWithSecretsKey(MANIFEST_PURPOSE, `${userId}|${widgetId}`, event)
  return `${widgetAppPath(widgetId)}manifest.webmanifest?u=${encodeURIComponent(userId)}&sig=${sig}`
}

export async function widgetAppManifestSignatureValid(
  event: H3Event,
  userId: string,
  widgetId: string,
  signature: string
): Promise<boolean> {
  if (!signature || !cloudSecretsConfigured(event)) return false
  const expected = await hmacWithSecretsKey(MANIFEST_PURPOSE, `${userId}|${widgetId}`, event)
  if (expected.length !== signature.length) return false
  let difference = 0
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  return difference === 0
}

/** The widget's last rendered still, as served for a Home Screen icon. */
export interface WidgetAppThumbnail { type: string, bytes: Uint8Array }

// The web stores a widget's last frame as a small square data URL (360×360 JPEG
// today). Anything else, or anything implausibly large, is not served as an icon.
const THUMBNAIL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/
const MAX_THUMBNAIL_CHARS = 1_500_000

export function decodeWidgetThumbnail(dataUrl: unknown): WidgetAppThumbnail | null {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_THUMBNAIL_CHARS) return null
  const m = THUMBNAIL_RE.exec(dataUrl)
  if (!m) return null
  const binary = atob(m[2]!)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return { type: m[1]!, bytes }
}

/** Cookie session validated by Auth; all reads use the caller's RLS client. */
async function widgetAppSession(event: H3Event, rawId: string) {
  setHeader(event, 'cache-control', 'private, no-store')
  setHeader(event, 'vary', 'Cookie')
  const id = assertSafeWidgetId(rawId)
  const db = await serverSupabaseClient<Database>(event)
  const { data, error } = await db.auth.getUser()
  if (error && (error.status === 0 || (error.status ?? 0) >= 500)) {
    throw createError({ statusCode: 503, statusMessage: 'Sign-in service temporarily unavailable' })
  }
  if (error || !data.user) throw createError({ statusCode: 401, statusMessage: 'Sign in to open this widget' })
  const widget = await readWidgetEmbed(db, data.user.id, id)
  if (!widget) {
    // An aal1 session on an account with a second factor reads nothing through RLS. That is
    // "not shown yet", and calling it "unavailable" would send them away from a code prompt.
    const claims = await requestUserClaims(event).catch(() => null)
    if (await secondFactorHidesRows(claims, serviceRoleClient() as never, data.user.id)) {
      throw createError({ statusCode: 403, statusMessage: 'Verify your authenticator app to open this widget', data: { stepUp: 'mfa' } })
    }
    throw createError({ statusCode: 404, statusMessage: 'Widget unavailable or access not granted' })
  }
  return { db, userId: data.user.id, id, widget }
}

export async function readWidgetApp(event: H3Event, rawId: string): Promise<WidgetAppPayload> {
  const { db, userId, id, widget } = await widgetAppSession(event, rawId)
  const [manifestUrl, appearance] = await Promise.all([
    widgetAppManifestUrl(event, userId, id),
    readWidgetAppAppearance(db, userId)
  ])
  return { ...widget, ...appearance, manifestUrl }
}

/** Which version is live, for the cheap check when an app comes back to the foreground. */
export async function readWidgetAppVersion(event: H3Event, rawId: string): Promise<{ versionId: string | null }> {
  setHeader(event, 'cache-control', 'private, no-store')
  setHeader(event, 'vary', 'Cookie')
  const id = assertSafeWidgetId(rawId)
  const db = await serverSupabaseClient<Database>(event)
  const { data: auth, error: authError } = await db.auth.getUser()
  if (authError || !auth.user) throw createError({ statusCode: 401, statusMessage: 'Sign in to open this widget' })
  const { data, error } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', auth.user.id)
    .eq('collection', 'widget')
    .eq('doc_id', id)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Widget read failed' })
  if (!data || data.deleted) throw createError({ statusCode: 404, statusMessage: 'Widget unavailable or access not granted' })
  const active = (data.data as { activeVersionId?: unknown } | null)?.activeVersionId
  return { versionId: typeof active === 'string' ? active : null }
}

/** The widget's last still, the picture the mobile grid shows, if it has a usable one. */
async function readWidgetThumbnail(db: Db, userId: string, id: string): Promise<WidgetAppThumbnail | null> {
  const { data } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', 'thumbnail')
    .eq('doc_id', id)
    .maybeSingle()
  const row = data as { data?: { dataUrl?: unknown } | null, deleted?: boolean } | null
  return row && !row.deleted ? decodeWidgetThumbnail(row.data?.dataUrl) : null
}

export interface WidgetAppIcon {
  title: string
  pwa: WidgetPwaIdentity | null
  /** The icon chosen on the phone (`head.icon`). */
  iconUrl: string | null
  /** Only read when neither of the above exists. */
  thumbnail: WidgetAppThumbnail | null
}

/**
 * What the Home Screen icon is: icons drawn for the app, else the icon chosen on the phone, else
 * the widget's last still, so the icon matches what the mobile grid shows.
 *
 * Two ways in. The install page's own `<link>` uses the browser's session cookie. The manifest
 * has no cookie (see widgetAppManifestUrl), so it links here with the same signature it was
 * fetched with, which already grants this widget's name and icon. Head-only reads either way:
 * an icon has no reason to load every version's code.
 */
export async function readWidgetAppIcon(event: H3Event, rawId: string): Promise<WidgetAppIcon> {
  setHeader(event, 'cache-control', 'private, no-store')
  setHeader(event, 'vary', 'Cookie')
  const id = assertSafeWidgetId(rawId)
  const query = getQuery(event)
  let db: Db
  let userId: string
  if (typeof query.sig === 'string') {
    userId = typeof query.u === 'string' ? query.u : ''
    if (!await widgetAppManifestSignatureValid(event, userId, id, query.sig)) {
      throw createError({ statusCode: 403, statusMessage: 'Invalid icon link' })
    }
    db = serviceRoleClient() as unknown as Db
  } else {
    db = await serverSupabaseClient<Database>(event)
    const { data, error } = await db.auth.getUser()
    if (error && (error.status === 0 || (error.status ?? 0) >= 500)) {
      throw createError({ statusCode: 503, statusMessage: 'Sign-in service temporarily unavailable' })
    }
    if (error || !data.user) throw createError({ statusCode: 401, statusMessage: 'Sign in to open this widget' })
    userId = data.user.id
  }
  const identity = await readWidgetAppIdentity(db, userId, id)
  if (!identity) throw createError({ statusCode: 404, statusMessage: 'Widget unavailable or access not granted' })
  const thumbnail = identity.pwa || identity.iconUrl ? null : await readWidgetThumbnail(db, userId, id)
  return { ...identity, thumbnail }
}

/** The manifest's link to the icon above, carrying the manifest's own signature. */
export function widgetAppSignedIconPath(widgetId: string, userId: string, signature: string): string {
  return `${widgetAppIconPath(widgetId)}?u=${encodeURIComponent(userId)}&sig=${encodeURIComponent(signature)}`
}
