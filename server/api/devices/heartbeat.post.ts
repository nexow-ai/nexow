// "This browser is here." The one write path for the device ledger.
//
// Called at boot, on wake, and on a slow timer while a tab is open. Each call:
//
//   1. resolves the caller's IP at the edge and refuses it if the account has
//      blocked that address — recording the refusal, because a deny list that
//      silently drops attempts tells the owner nothing;
//   2. upserts the (account, device) row with the current IP + coarse location;
//   3. opens a login-history entry when this is a NEW session (a session_id the
//      device hasn't checked in with before) or the device has been away long
//      enough to count as coming back;
//   4. reports whether the device has been revoked from somewhere else, which is
//      the offline half of revocation — realtime handles a device that is online,
//      this handles one that was closed when the owner hit "sign out".
//
// The device only ever supplies its key and its own user-agent labels. IP,
// location, timestamps, login counts and the revoked flag are all server-owned;
// see app/devices/deviceContract.ts for why that seam is where it is.

import { authUserId } from '../../utils/authUserId'
import { requestUserClaims } from '../../utils/requestUser'
import { serviceRoleClient } from '../../utils/supabaseService'
import { clientIp, edgeCountryCode, resolveGeo } from '../../utils/deviceGeo'
import { findBlockingRule } from '../../utils/ipBlocks'
import { readIpBlocks, type ServiceClient } from '../../utils/deviceRows'
import { readPolicyState, recordSecurityEvent } from '../../utils/securityRows'
import { countryAllowed, normalizeCountryCode } from '~/utils/security/securityContract'
import {
  isDeviceKey,
  normalizeHints,
  RESUME_GAP_MS,
  type HeartbeatRequest,
  type HeartbeatResponse
} from '~/devices/deviceContract'

/** The GoTrue session id, when the JWT carries one (it does for a real session). */
function sessionIdOf(user: { session_id?: unknown }): string | null {
  const id = user.session_id
  return typeof id === 'string' && id.length <= 64 ? id : null
}

export default defineEventHandler(async (event): Promise<HeartbeatResponse> => {
  // Claims, not just the id: `session_id` below is a token claim and exists in
  // no column anywhere, which is why this route reads the whole payload.
  const user = await requestUserClaims(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<HeartbeatRequest>(event)
  if (!isDeviceKey(body?.deviceKey)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid device key' })
  }
  const deviceKey = body.deviceKey
  const hints = normalizeHints(body)
  const reason = body?.reason === 'wake' || body?.reason === 'tick' ? body.reason : 'boot'

  const supabase = serviceRoleClient() as ServiceClient
  const ip = clientIp(event)
  const now = new Date()
  const nowIso = now.toISOString()

  // The four reads below depend on nothing but the user and the device key, so they run
  // together: this route used to take them one after another, four round trips to the
  // database on every boot, wake and tick. Nothing is written until all of them are in.
  //
  // Both guards are read straight from the tables here, NOT from the caches the
  // request middleware uses. This is the path that actually ends a session, so it
  // fails closed on an unreadable list (readIpBlocks / readPolicyState throw, which
  // rejects the whole Promise.all just as it aborted the sequence) and never serves a
  // stale allow.
  const [{ data: profileRow }, blocks, { tier, effective: policy }, { data: existing }] = await Promise.all([
    supabase.from('profiles').select('storage_mode').eq('id', userId).maybeSingle(),
    readIpBlocks(supabase, userId),
    readPolicyState(supabase, userId),
    supabase.from('user_devices').select('*').eq('user_id', userId).eq('device_key', deviceKey).maybeSingle()
  ])
  // Privacy mode (profiles.storage_mode = 'local') keeps the account's data off our
  // servers. Session bookkeeping still runs — knowing which devices hold a session,
  // and being able to end one, is worth more to that user than to anyone — but the
  // ADDRESS and its location are not recorded: a location trail is precisely what
  // they opted out of. The deny list is still enforced below; matching an address
  // in memory does not require storing it. Read from the profile, not the request,
  // so the client cannot choose which side of this line it falls on.
  const privateMode = profileRow?.storage_mode === 'local'
  const storedIp = privateMode ? null : ip

  // ── 1. Deny list + location guard ──────────────────────────────────────────
  // Decided before anything is written: a refused connection must not get to refresh
  // its own last_seen_at, and must not look "active" in the panel that refused it.
  const blocking = findBlockingRule(ip, blocks)

  if (blocking) {
    // Revoke whatever row exists (the block is retroactive — that is the point) and
    // log the attempt against it so the owner can see the deny list working.
    if (existing) {
      await supabase
        .from('user_devices')
        .update({ revoked_at: existing.revoked_at ?? nowIso, revoked_reason: 'ip_blocked' })
        .eq('id', existing.id)
      await supabase.from('user_device_logins').insert({
        user_id: userId,
        device_id: existing.id,
        occurred_at: nowIso,
        kind: 'blocked',
        ip: storedIp,
        user_agent: hints.userAgent,
        session_id: sessionIdOf(user)
      })
    }
    await recordSecurityEvent(
      supabase,
      userId,
      { kind: 'blocked_ip', ip: storedIp, subject: blocking.ip, deviceId: existing?.id ?? null },
      { tier, policy }
    )
    throw createError({
      statusCode: 403,
      statusMessage: 'This IP address is blocked for your account',
      data: { blocked: true, reason: 'ip', rule: blocking.ip }
    })
  }

  // The location guard (Sponsor). Read from the EDGE, like the middleware does, so
  // both enforcement points judge the same country — and so the check costs nothing
  // on the busiest authenticated route in the app. An unplaceable address passes
  // (see countryAllowed): a VPN is not evidence of an intruder.
  const edgeCountry = edgeCountryCode(event)
  if (!countryAllowed(edgeCountry, policy.allowedCountries)) {
    if (existing) {
      await supabase
        .from('user_devices')
        .update({ revoked_at: existing.revoked_at ?? nowIso, revoked_reason: 'ip_blocked' })
        .eq('id', existing.id)
      await supabase.from('user_device_logins').insert({
        user_id: userId,
        device_id: existing.id,
        occurred_at: nowIso,
        kind: 'blocked',
        ip: storedIp,
        country_code: privateMode ? null : edgeCountry,
        user_agent: hints.userAgent,
        session_id: sessionIdOf(user)
      })
    }
    await recordSecurityEvent(
      supabase,
      userId,
      {
        kind: 'blocked_country',
        ip: storedIp,
        countryCode: privateMode ? null : edgeCountry,
        subject: edgeCountry,
        deviceId: existing?.id ?? null
      },
      { tier, policy }
    )
    throw createError({
      statusCode: 403,
      statusMessage: 'Your account only allows connections from its trusted countries',
      data: { blocked: true, reason: 'country', rule: edgeCountry ?? '??' }
    })
  }

  // ── 2. Location ────────────────────────────────────────────────────────────
  // Only when the address actually changed (or we've never placed this device).
  // A tab checking in every five minutes from the same café must not re-run the
  // optional lookup 288 times a day.
  const ipChanged = !existing || existing.last_ip !== storedIp
  const geo =
    privateMode || !(ipChanged || !existing?.last_country_code) ? null : await resolveGeo(event, ip)

  const BLANK_LOCATION = {
    last_city: null,
    last_region: null,
    last_country: null,
    last_country_code: null,
    last_latitude: null,
    last_longitude: null,
    last_timezone: null,
    last_org: null
  }
  // Privacy mode also CLEARS whatever was recorded before the switch — turning it on
  // must erase the trail, not merely stop adding to it.
  const location = privateMode
    ? BLANK_LOCATION
    : geo
      ? {
          last_city: geo.city,
          last_region: geo.region,
          last_country: geo.country,
          last_country_code: geo.countryCode,
          last_latitude: geo.latitude,
          last_longitude: geo.longitude,
          last_timezone: geo.timezone,
          last_org: geo.org
        }
      : {}

  // ── 3. Is this a new sign-in? ──────────────────────────────────────────────
  const sessionId = sessionIdOf(user)
  const lastSeen = existing ? Date.parse(existing.last_seen_at) : 0
  const awayTooLong = Number.isFinite(lastSeen) && now.getTime() - lastSeen > RESUME_GAP_MS
  // A session id we have not logged for this device means a genuine new sign-in.
  // Without the claim (older tokens) fall back to "the device row is new".
  const knownSession = existing && sessionId ? await hasLoggedSession(supabase, existing.id, sessionId) : false
  const isNewLogin = !existing || (sessionId ? !knownSession : false)
  // 'boot' is the only reason that can open a resume entry: a timer tick or a wake
  // on a tab that has been open all along is not the user arriving.
  const isResume = !isNewLogin && awayTooLong && reason !== 'tick'

  // ── 4. Upsert ──────────────────────────────────────────────────────────────
  const identity = {
    platform: hints.platform,
    device_type: hints.deviceType,
    os_version: hints.osVersion,
    browser: hints.browser,
    browser_version: hints.browserVersion,
    user_agent: hints.userAgent
  }

  let deviceId: string
  let revoked = false

  if (existing) {
    // A revoked device stays revoked until the owner un-does it by signing in
    // again — which mints a new session id and lands in the isNewLogin branch.
    const clearRevocation = isNewLogin && existing.revoked_at
    const { data, error } = await supabase
      .from('user_devices')
      .update({
        ...identity,
        ...location,
        last_ip: storedIp,
        last_seen_at: nowIso,
        ...(isNewLogin
          ? { last_login_at: nowIso, login_count: existing.login_count + 1 }
          : {}),
        ...(clearRevocation ? { revoked_at: null, revoked_reason: null } : {})
      })
      .eq('id', existing.id)
      .select('id, revoked_at')
      .maybeSingle()
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not record this device' })
    deviceId = data?.id ?? existing.id
    revoked = !!data?.revoked_at
  } else {
    const { data, error } = await supabase
      .from('user_devices')
      .insert({
        user_id: userId,
        device_key: deviceKey,
        ...identity,
        ...location,
        last_ip: storedIp,
        first_seen_at: nowIso,
        last_seen_at: nowIso,
        last_login_at: nowIso,
        login_count: 1
      })
      .select('id, revoked_at')
      .single()
    if (error || !data) {
      throw createError({ statusCode: 500, statusMessage: 'Could not register this device' })
    }
    deviceId = data.id
  }

  // ── 5. History ─────────────────────────────────────────────────────────────
  if (isNewLogin || isResume) {
    // Reuse the device's last known place when the address didn't change (no fresh
    // geo was resolved). In privacy mode there is nothing to reuse and nothing to
    // record — the entry keeps its timestamp and nothing else.
    const blank = {
      city: null,
      region: null,
      country: null,
      countryCode: null,
      timezone: null,
      org: null,
      latitude: null,
      longitude: null
    }
    const at = privateMode
      ? blank
      : (geo ?? {
          ...blank,
          city: existing?.last_city ?? null,
          region: existing?.last_region ?? null,
          country: existing?.last_country ?? null,
          countryCode: existing?.last_country_code ?? null,
          timezone: existing?.last_timezone ?? null,
          org: existing?.last_org ?? null,
          latitude: existing?.last_latitude ?? null,
          longitude: existing?.last_longitude ?? null
        })
    // Best-effort: the device is already recorded, and losing one history row is
    // not worth failing the boot the client is waiting on.
    await supabase
      .from('user_device_logins')
      .insert({
        user_id: userId,
        device_id: deviceId,
        occurred_at: nowIso,
        kind: isNewLogin ? 'login' : 'resume',
        ip: storedIp,
        city: at.city,
        region: at.region,
        country: at.country,
        country_code: at.countryCode,
        latitude: at.latitude,
        longitude: at.longitude,
        timezone: at.timezone,
        org: at.org,
        user_agent: hints.userAgent,
        session_id: sessionId
      })
      .then(({ error }) => {
        if (error) console.warn('[devices] login history write failed:', error.message)
      })

    // ── 6. Security alerts (Supporter) ───────────────────────────────────────
    // Only the two things worth waking someone up for. An ordinary sign-in on a
    // device you use every day is not an event; a browser this account has never
    // seen, or a familiar browser suddenly in another country, is.
    //
    // The device label comes from the same self-reported hints the panel renders,
    // and is clamped by the writer — it is a caption, never a fact.
    const label = [hints.browser, hints.platform !== 'unknown' ? hints.platform : null]
      .filter(Boolean)
      .join(' · ')
    if (!existing) {
      await recordSecurityEvent(
        supabase,
        userId,
        {
          kind: 'new_device',
          ip: storedIp,
          city: privateMode ? null : (geo?.city ?? null),
          country: privateMode ? null : (geo?.country ?? null),
          countryCode: privateMode ? null : (geo?.countryCode ?? edgeCountry),
          subject: label || null,
          deviceId
        },
        { tier, policy }
      )
    } else {
      // A country change on a KNOWN device. Compared against what the row said
      // BEFORE this request updated it, and skipped when either side is unknown —
      // "unplaceable → Spain" is a CDN detail, not a journey.
      const was = normalizeCountryCode(existing.last_country_code)
      const now = normalizeCountryCode(privateMode ? null : (geo?.countryCode ?? edgeCountry))
      if (was && now && was !== now) {
        await recordSecurityEvent(
          supabase,
          userId,
          {
            kind: 'new_location',
            ip: storedIp,
            city: geo?.city ?? null,
            country: geo?.country ?? null,
            countryCode: now,
            subject: label || null,
            deviceId
          },
          { tier, policy }
        )
      }
    }
  }

  // `ip` mirrors what was RECORDED, not what was seen — in privacy mode that is
  // null, and the panel says "not recorded" rather than showing an address the
  // account deliberately doesn't keep.
  return { deviceId, revoked, ip: storedIp }
})

/** Whether this device has already logged an entry for `sessionId`. */
async function hasLoggedSession(supabase: ServiceClient, deviceId: string, sessionId: string): Promise<boolean> {
  const { data } = await supabase
    .from('user_device_logins')
    .select('id')
    .eq('device_id', deviceId)
    .eq('session_id', sessionId)
    .limit(1)
  return !!data?.length
}
