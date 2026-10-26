#!/usr/bin/env node
/**
 * THE @nexow ACCOUNT — the official profile that answers "@nexow …" in threads
 * (supabase/migrations/0176_nexow_replies.sql). The starter pack and the template library
 * are published by a separate account, @nexowstudio (starter/scripts/lib/supa.ts).
 *
 *   bun run nexow:account                 # dry run: say what would change, change nothing
 *   bun run nexow:account --yes           # create or mark it on the project in .env
 *   bun run nexow:account --email bot@nexow.ai --yes
 *
 * Idempotent. In order:
 *   1. a profile with username `nexow` exists → make sure it is `is_official` and
 *      named "Nexow" (an account seeded by starter:seed before 0176 gets the flag);
 *   2. otherwise → create the auth user (email confirmed, a random password nobody
 *      keeps: the account never signs in, the server writes as it through
 *      post_nexow_reply), then stamp handle + name + flag in ONE update. The handle
 *      cannot come from user_metadata: since 0176 `nexow` is reserved for an
 *      official row, and handle_new_user would be refused.
 *
 * Requires 0176 applied first (the `is_official` column). The target project comes
 * from `.env` (NUXT_PUBLIC_SUPABASE_URL, NUXT_SUPABASE_SECRET_KEY); nothing is written
 * without `--yes`. If the service key cannot update `profiles` on that project, the
 * script prints the SQL to run in the SQL editor instead.
 */

import { randomBytes } from 'node:crypto'
import { projectRef, service } from '../starter/scripts/lib/supa'

const args = process.argv.slice(2)
const apply = args.includes('--yes')

function arg(name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

const USERNAME = 'nexow'
const DISPLAY_NAME = 'Nexow'
const email = (arg('--email') ?? process.env.NEXOW_OFFICIAL_EMAIL ?? 'bot@nexow.ai').trim().toLowerCase()

function markSql(userId: string): string {
  return [
    'update public.profiles',
    `   set username = '${USERNAME}', display_name = '${DISPLAY_NAME}', is_official = true`,
    ` where id = '${userId}';`
  ].join('\n')
}

async function main(): Promise<void> {
  const admin = service()
  const ref = projectRef()
  console.log(`${apply ? 'Applying' : 'Dry run'} on project "${ref}"`)

  const { data: profile, error: readError } = await admin
    .from('profiles')
    .select('id, username, display_name, is_official')
    .eq('username', USERNAME)
    .maybeSingle()
  if (readError) throw new Error(`Could not read profiles (is 0176 applied?): ${readError.message}`)

  let userId = profile?.id as string | undefined
  if (profile && profile.is_official === true && profile.display_name === DISPLAY_NAME) {
    console.log(`  ✓ @${USERNAME} (${userId}) is already official — nothing to do`)
    return
  }

  if (!userId) {
    if (!apply) {
      console.log(`  · would create ${email} and stamp it @${USERNAME} / "${DISPLAY_NAME}" / official`)
      console.log('  Re-run with --yes to apply.')
      return
    }
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: randomBytes(32).toString('base64url'),
      email_confirm: true,
      user_metadata: { display_name: DISPLAY_NAME }
    })
    if (error || !data.user) throw new Error(`Could not create ${email}: ${error?.message}`)
    userId = data.user.id
    console.log(`  ✓ created ${email} (${userId})`)
  } else if (!apply) {
    console.log(`  · would mark @${USERNAME} (${userId}) official and name it "${DISPLAY_NAME}"`)
    console.log('  Re-run with --yes to apply.')
    return
  }

  const { error: markError } = await admin
    .from('profiles')
    .update({ username: USERNAME, display_name: DISPLAY_NAME, is_official: true })
    .eq('id', userId)
  if (markError) {
    console.warn(`  ! the service key could not update the profile: ${markError.message}`)
    console.warn('  Run this in the SQL editor instead:\n')
    console.warn(markSql(userId))
    process.exit(1)
  }
  console.log(`  ✓ @${USERNAME} is official`)
}

main().catch((error: Error) => {
  console.error(error.message)
  process.exit(1)
})
