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
 */

import { config } from 'dotenv'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../../..')

config({ path: resolve(ROOT, '.env') })

export const OFFICIAL_USERNAME = (process.env.NEXOW_OFFICIAL_USERNAME || 'nexow').trim().toLowerCase()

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

/** A signed-in session for the official account. */
export async function official(): Promise<{ client: SupabaseClient; userId: string }> {
  const client = createClient(projectUrl(), need('NUXT_PUBLIC_SUPABASE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false }
  })
  const { data, error } = await client.auth.signInWithPassword({
    email: need('NEXOW_OFFICIAL_EMAIL'),
    password: need('NEXOW_OFFICIAL_PASSWORD')
  })
  if (error || !data.user) {
    console.error(`Could not sign in as the official account: ${error?.message ?? 'no user returned'}`)
    console.error('Run `bun run starter:seed --ensure-account --yes` first, or check NEXOW_OFFICIAL_* in .env.')
    process.exit(1)
  }
  return { client, userId: data.user.id }
}

/**
 * Create the official account if this project doesn't have it yet, and make sure its
 * profile carries the official username.
 *
 * `handle_new_user` (0001/0007) seeds the profile from `user_metadata.username`, so a
 * fresh create needs nothing more. An account that already exists (a project seeded
 * before this script grew the step) gets its username asserted instead.
 */
export async function ensureOfficialAccount(): Promise<string> {
  const admin = service()
  const email = need('NEXOW_OFFICIAL_EMAIL')
  const password = need('NEXOW_OFFICIAL_PASSWORD')

  const existing = await admin
    .from('profiles')
    .select('id, username')
    .eq('username', OFFICIAL_USERNAME)
    .maybeSingle()
  if (existing.data?.id) {
    console.log(`  ✓ official account @${OFFICIAL_USERNAME} already exists`)
    return existing.data.id
  }

  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { username: OFFICIAL_USERNAME, display_name: 'Nexow' }
  })
  if (created.error || !created.data.user) {
    console.error(`Could not create the official account: ${created.error?.message}`)
    process.exit(1)
  }
  const userId = created.data.user.id
  // Belt and braces: if the trigger ever stops seeding the username, the pack would
  // publish under an anonymous author and every install would credit nobody.
  const patched = await admin
    .from('profiles')
    .update({ username: OFFICIAL_USERNAME, display_name: 'Nexow' })
    .eq('id', userId)
  if (patched.error) {
    console.error(`Created the account but could not stamp its username: ${patched.error.message}`)
    process.exit(1)
  }
  console.log(`  ✓ created official account @${OFFICIAL_USERNAME}`)
  return userId
}
