import { createError, setHeader, type H3Event } from 'h3'
import { serverSupabaseClient } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { widgetAppPath } from '~/widgets/pwa/contract'
import { assertSafeWidgetId, readWidgetEmbed, type WidgetEmbedPayload } from './widgetEmbed'
import { cloudSecretsConfigured, hmacWithSecretsKey } from './secretBox'
import { requestUserClaims } from './requestUser'
import { secondFactorHidesRows } from './sessionAal'
import { serviceRoleClient } from './supabaseService'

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

/** Cookie session validated by Auth; all reads use the caller's RLS client. */
export async function readWidgetApp(event: H3Event, rawId: string): Promise<WidgetAppPayload> {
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
  const [manifestUrl, appearance] = await Promise.all([
    widgetAppManifestUrl(event, data.user.id, id),
    readWidgetAppAppearance(db, data.user.id)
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
