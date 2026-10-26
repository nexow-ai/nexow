/**
 * Talking to Supabase from the starter scripts.
 *
 * TWO clients, on purpose:
 *
 *   service()  — the service role. Writes `widget_templates` (which has no write
 *                policy at all) and creates the official account. Never used to
 *                publish, because a service-role request has no `auth.uid()` and
 *                `publish_marketplace_asset` would (correctly) refuse it.
 *
 *   official() — a NORMAL signed-in session for the official account. This is what
 *                publishes, so a starter widget goes through the exact same RPC,
 *                sanitizers, lineage stamping and rate limits as any author's work.
 *                Nothing about the built-in examples is special-cased server-side.
 *
 * The target project comes from `.env`, like every other script here: whichever
 * NUXT_PUBLIC_SUPABASE_URL is set is the one that gets written. Because that URL is
 * usually production, every write path demands `--yes`.
 *
 * Secrets: NUXT_PUBLIC_SUPABASE_URL/KEY and NUXT_SUPABASE_SECRET_KEY, all of which
 * `.env` already has. NEXOW_OFFICIAL_USERNAME (default `nexowstudio`), NEXOW_OFFICIAL_EMAIL
 * and NEXOW_OFFICIAL_PASSWORD are optional overrides — see official() below.
 */

import { config } from 'dotenv'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../../..')

config({ path: resolve(ROOT, '.env') })

// The account the starter pack and the template library are published under. Not
// `@nexow`: since 0176 that handle is the official account that answers "@nexow …" in
// threads, and a publisher that also replied under its own templates read as a bot
// talking to itself. Renamed in prod on 2026-10-26.
export const OFFICIAL_USERNAME = (process.env.NEXOW_OFFICIAL_USERNAME || 'nexowstudio').trim().toLowerCase()
const OFFICIAL_DISPLAY_NAME = OFFICIAL_USERNAME === 'nexow' ? 'Nexow' : 'Nexow Studio'
/** Only the reserved `nexow` handle carries the official flag (see 0176). */
const OFFICIAL_FLAG = OFFICIAL_USERNAME === 'nexow'

function need(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    console.error(`${name} is unset. Add it to .env or export it before running.`)
    process.exit(1)
  }
  return value
}

export function projectUrl(): string {
  return need('NUXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '')
}

/** `abcdefgh` from `https://abcdefgh.supabase.co` — what gets printed before a write,
 *  so nobody discovers which project they seeded after the fact. */
export function projectRef(): string {
  const url = projectUrl()
  const host = url.replace(/^https?:\/\//, '').split('/')[0] ?? url
  return host.endsWith('.supabase.co') ? host.split('.')[0]! : host
}

export function isLocalProject(): boolean {
  const url = projectUrl()
  return url.includes('localhost') || url.includes('127.0.0.1')
}

/**
 * Refuse to write to a remote project without an explicit `--yes`.
 *
 * The seed script publishes real, public, permanent marketplace rows under the
 * official account — history there is append-only, so an accidental run against
 * production cannot be undone, only unlisted.
 */
export function confirmWrite(action: string): void {
  if (isLocalProject() || process.argv.includes('--yes')) return
  console.error(`Refusing to ${action} on project "${projectRef()}" without --yes.`)
  console.error('Marketplace history is append-only: a mistaken publish can be unlisted, never removed.')
  process.exit(1)
}

export function service(): SupabaseClient {
  return createClient(projectUrl(), need('NUXT_SUPABASE_SECRET_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false }
  })
}

/**
 * A signed-out client: reads exactly what any visitor can. The service role is NOT
 * granted `marketplace_assets` (only the curation tables it writes), so a listing's
 * public columns — its gallery, say — are read the way the catalogue reads them.
 */
export function publicClient(): SupabaseClient {
  return createClient(projectUrl(), need('NUXT_PUBLIC_SUPABASE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false }
  })
}

/** The official account's user id, looked up by username with the service role. */
export async function officialProfileId(): Promise<string> {
  const { data, error } = await service()
    .from('profiles')
    .select('id')
    .eq('username', OFFICIAL_USERNAME)
    .maybeSingle()
  if (error) {
    console.error(`Could not look up @${OFFICIAL_USERNAME}: ${error.message}`)
    process.exit(1)
  }
  if (!data?.id) {
    console.error(`No account with username @${OFFICIAL_USERNAME} on project "${projectRef()}".`)
    console.error('Create it with `bun run starter:seed --ensure-account --yes`, or set NEXOW_OFFICIAL_USERNAME.')
    process.exit(1)
  }
  return data.id
}

/**
 * A signed-in session for the official account.
 *
 * NO PASSWORD NEEDED by default: the service key can mint a one-time link for its own
 * project's user and redeem it, which is the same thing an email sign-in does with one
 * fewer secret to keep in `.env`. Set NEXOW_OFFICIAL_PASSWORD to sign in the ordinary
 * way instead (useful against a project whose service key you don't hold).
 *
 * The account is found by USERNAME, not by email — `@nexowstudio` is the identity the pack is
 * published under, and it is the thing a reader sees.
 */
export async function official(): Promise<{ client: SupabaseClient; userId: string }> {
  const admin = service()
  const client = createClient(projectUrl(), need('NUXT_PUBLIC_SUPABASE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false }
  })

  const profileId = await officialProfileId()
  const { data: found } = await admin.auth.admin.getUserById(profileId)
  const email = process.env.NEXOW_OFFICIAL_EMAIL?.trim() || found.user?.email || ''
  if (!email) {
    console.error(`@${OFFICIAL_USERNAME} has no email address to sign in with.`)
    process.exit(1)
  }

  const password = process.env.NEXOW_OFFICIAL_PASSWORD?.trim()
  if (password) {
    const { data, error } = await client.auth.signInWithPassword({ email, password })
    if (error || !data.user) {
      console.error(`Could not sign in as @${OFFICIAL_USERNAME}: ${error?.message ?? 'no user returned'}`)
      process.exit(1)
    }
    return { client, userId: data.user.id }
  }

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  const tokenHash = (link?.properties as { hashed_token?: string } | undefined)?.hashed_token
  if (linkError || !tokenHash) {
    console.error(`Could not mint a session for @${OFFICIAL_USERNAME}: ${linkError?.message ?? 'no token'}`)
    console.error('Set NEXOW_OFFICIAL_PASSWORD in .env to sign in with a password instead.')
    process.exit(1)
  }
  const { data, error } = await client.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' })
  if (error || !data.user) {
    console.error(`Could not redeem the session for @${OFFICIAL_USERNAME}: ${error?.message ?? 'no user'}`)
    process.exit(1)
  }
  return { client, userId: data.user.id }
}

/**
 * Create the official account if this project doesn't have it yet, and make sure its
 * profile carries the official username and the official flag.
 *
 * Since 0176 the `nexow` handle is reserved for a row with `is_official = true`, so
 * sign-up can no longer seed it from `user_metadata.username` (handle_new_user would
 * hit `username_reserved`). The account is created without a handle, then stamped
 * with handle, name and flag in ONE update, run with the service key.
 */
export async function ensureOfficialAccount(): Promise<string> {
  const admin = service()
  const email = need('NEXOW_OFFICIAL_EMAIL')
  const password = need('NEXOW_OFFICIAL_PASSWORD')

  const existing = await admin
    .from('profiles')
    .select('id, username, is_official')
    .eq('username', OFFICIAL_USERNAME)
    .maybeSingle()
  if (existing.data?.id) {
    if (OFFICIAL_FLAG && existing.data.is_official !== true) {
      const flagged = await admin.from('profiles').update({ is_official: true }).eq('id', existing.data.id)
      if (flagged.error) console.warn(`  ! could not mark @${OFFICIAL_USERNAME} official: ${flagged.error.message}`)
    }
    console.log(`  ✓ official account @${OFFICIAL_USERNAME} already exists`)
    return existing.data.id
  }

  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: OFFICIAL_DISPLAY_NAME }
  })
  if (created.error || !created.data.user) {
    console.error(`Could not create the official account: ${created.error?.message}`)
    process.exit(1)
  }
  const userId = created.data.user.id
  // The handle is stamped here, not by handle_new_user (see above). Without it the
  // pack would publish under an anonymous author and every install would credit nobody.
  const patched = await admin
    .from('profiles')
    .update({ username: OFFICIAL_USERNAME, display_name: OFFICIAL_DISPLAY_NAME, is_official: OFFICIAL_FLAG })
    .eq('id', userId)
  if (patched.error) {
    console.error(`Created the account but could not stamp its username: ${patched.error.message}`)
    process.exit(1)
  }
  console.log(`  ✓ created official account @${OFFICIAL_USERNAME}`)
  return userId
}
