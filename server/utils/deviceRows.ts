// Row ↔ contract mapping for the Devices surface, plus the two reads every
// /api/devices/* handler needs (the account's deny list, and one device row).
//
// Kept out of the handlers so the wire shape is defined once: the client's
// DeviceRecord is camelCase and lossless about what is unknown (null, never ''),
// while the table is snake_case with nullable text everywhere.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import {
  asDeviceType,
  asPlatform,
  DEVICE_LOGIN_PAGE,
  type DeviceLoginRecord,
  type DeviceRecord,
  type IpBlockRecord
} from '~/devices/deviceContract'

export type ServiceClient = SupabaseClient<Database>

type DeviceRow = Database['public']['Tables']['user_devices']['Row']
type LoginRow = Database['public']['Tables']['user_device_logins']['Row']
type BlockRow = Database['public']['Tables']['user_ip_blocks']['Row']

export function toDeviceRecord(row: DeviceRow): DeviceRecord {
  return {
    id: row.id,
    deviceKey: row.device_key,
    platform: asPlatform(row.platform),
    deviceType: asDeviceType(row.device_type),
    osVersion: row.os_version,
    browser: row.browser,
    browserVersion: row.browser_version,
    userAgent: row.user_agent,
    ip: row.last_ip,
    city: row.last_city,
    region: row.last_region,
    country: row.last_country,
    countryCode: row.last_country_code,
    latitude: row.last_latitude,
    longitude: row.last_longitude,
    timezone: row.last_timezone,
    org: row.last_org,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    lastLoginAt: row.last_login_at,
    loginCount: row.login_count,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason
  }
}

export function toLoginRecord(row: LoginRow): DeviceLoginRecord {
  return {
    id: row.id,
    deviceId: row.device_id,
    occurredAt: row.occurred_at,
    kind: (row.kind === 'resume' || row.kind === 'blocked' ? row.kind : 'login'),
    ip: row.ip,
    city: row.city,
    region: row.region,
    country: row.country,
    countryCode: row.country_code,
    org: row.org
  }
}

export function toBlockRecord(row: BlockRow): IpBlockRecord {
  return { id: row.id, ip: row.ip, note: row.note, createdAt: row.created_at }
}

/** The account's deny list, newest first. Throws on a read failure — a heartbeat
 *  that can't read the deny list must NOT proceed as if the list were empty. */
export async function readIpBlocks(supabase: ServiceClient, userId: string): Promise<BlockRow[]> {
  const { data, error } = await supabase
    .from('user_ip_blocks')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the blocked-IP list' })
  return data ?? []
}

/** Every device on the account, most recently seen first. */
export async function readDevices(supabase: ServiceClient, userId: string): Promise<DeviceRow[]> {
  const { data, error } = await supabase
    .from('user_devices')
    .select('*')
    .eq('user_id', userId)
    .order('last_seen_at', { ascending: false })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read your devices' })
  return data ?? []
}

/** The account's login history across all devices, newest first. */
export async function readLogins(supabase: ServiceClient, userId: string): Promise<LoginRow[]> {
  const { data, error } = await supabase
    .from('user_device_logins')
    .select('*')
    .eq('user_id', userId)
    .order('occurred_at', { ascending: false })
    .limit(DEVICE_LOGIN_PAGE)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read your login history' })
  return data ?? []
}

/**
 * Load one device row that belongs to `userId`.
 *
 * The user_id filter is the authorization check, not a convenience: this runs
 * under the service role, which bypasses RLS, so a handler that looked a device up
 * by id alone would happily revoke a stranger's session for anyone who could guess
 * a uuid.
 */
export async function readOwnedDevice(
  supabase: ServiceClient,
  userId: string,
  deviceId: string
): Promise<DeviceRow> {
  const { data, error } = await supabase
    .from('user_devices')
    .select('*')
    .eq('id', deviceId)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read that device' })
  if (!data) throw createError({ statusCode: 404, statusMessage: 'Device not found' })
  return data
}
