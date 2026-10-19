#!/usr/bin/env node
/**
 * STORE REVIEW ACCOUNT — the sign-in Google Play and App Store reviewers use.
 *
 *   bun run review:account --yes                       # create it, or reset its password
 *   bun run review:account --email review@nexow.ai --yes
 *   bun run review:account --plan free --yes           # leave it on the free plan
 *
 * Store review needs a real account on the production project: the apps open on a
 * sign-in screen, and a reviewer may neither create an account nor use a personal
 * one. This makes that account (email confirmed, username claimed, so the app skips
 * onboarding) and gives it a fresh random password on every run, printed once — paste
 * it into Play Console → App content → Sign in details, and App Store Connect → App
 * Review Information. Re-running rotates the password; update both consoles after.
 *
 * It is put on Elite (`sponsor`) for a year by default, with that plan's credits, so a
 * reviewer reaches every feature without paying — Play reviewers may not make purchases.
 * There is no Stripe subscription behind it; the plan simply runs out at the period end.
 *
 * The target project comes from `.env` (NUXT_PUBLIC_SUPABASE_URL, NUXT_SUPABASE_SECRET_KEY),
 * like the starter scripts, and a remote project demands `--yes`.
 */

import { randomBytes } from 'node:crypto'
import { isPaidPlan, planCredits, type PlanKey } from '../app/billing/plans'
import { resolveMarginPct } from '../app/billing/pricing'
import { confirmWrite, projectRef, service } from '../starter/scripts/lib/supa'

const args = process.argv.slice(2)

function arg(name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

const email = (arg('--email') ?? process.env.NEXOW_REVIEW_EMAIL ?? 'review@nexow.ai').trim().toLowerCase()
const plan = (arg('--plan') ?? 'sponsor').trim() as PlanKey
const username = (arg('--username') ?? process.env.NEXOW_REVIEW_USERNAME ?? 'storereview').trim().toLowerCase()

/** 20 characters a reviewer can type without ambiguity: no 0/O, 1/l/I. */
function newPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  return [...randomBytes(20)].map(b => alphabet[b % alphabet.length]).join('')
}

async function main(): Promise<void> {
  if (plan !== 'free' && !isPaidPlan(plan)) throw new Error(`--plan must be free, supporter or sponsor, not "${plan}"`)
  confirmWrite(`create or reset the store review account ${email}`)
  const admin = service()
  const password = newPassword()

  // listUsers has no email filter; the account is looked up through its profile's
  // username first, then by paging the (small) user list as a fallback.
  const { data: profile } = await admin.from('profiles').select('id').eq('username', username).maybeSingle()
  let userId = profile?.id as string | undefined
  if (!userId) {
    for (let page = 1; !userId; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
      if (error) throw new Error(`Could not list users: ${error.message}`)
      userId = data.users.find(u => u.email?.toLowerCase() === email)?.id
      if (data.users.length < 1000) break
    }
  }

  if (userId) {
    const { error } = await admin.auth.admin.updateUserById(userId, { password, email_confirm: true })
    if (error) throw new Error(`Could not reset the password: ${error.message}`)
    console.log(`  ✓ reset the password of ${email} on "${projectRef()}"`)
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { username, display_name: 'Store Review' }
    })
    if (error || !data.user) throw new Error(`Could not create the account: ${error?.message}`)
    userId = data.user.id
    console.log(`  ✓ created ${email} on "${projectRef()}"`)
  }

  if (isPaidPlan(plan)) {
    // What invoice.paid does for a real subscriber (server/api/billing/webhook.post.ts):
    // reset the plan's credit lot, then record the plan on the account.
    const periodEnd = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString()
    const credits = planCredits(plan, resolveMarginPct(process.env.NUXT_PUBLIC_CREDIT_MARGIN_PCT))
    const { error: grantError } = await admin.rpc('reset_plan_credits', {
      p_user_id: userId,
      p_amount: credits,
      p_expires_at: periodEnd,
      p_idempotency_key: `store-review:${userId}:${periodEnd.slice(0, 10)}`
    })
    if (grantError) throw new Error(`Could not grant the ${plan} credits: ${grantError.message}`)
    const { error: planError } = await admin
      .from('credit_accounts')
      .update({
        plan_key: plan,
        subscription_status: 'active',
        current_period_end: periodEnd,
        cancel_at_period_end: true,
        updated_at: new Date().toISOString()
      })
      .eq('user_id', userId)
    if (planError) throw new Error(`Could not set the ${plan} plan: ${planError.message}`)
    console.log(`  ✓ ${plan} plan until ${periodEnd.slice(0, 10)}, ${credits.toLocaleString('en-US')} credits`)
  }

  console.log('')
  console.log(`  email     ${email}`)
  console.log(`  password  ${password}`)
  console.log('')
  console.log('  Shown once. Paste it into the store consoles now.')

  // handle_new_user seeds the username from user_metadata, which is what normally
  // claims it. The service role has no table grant on `profiles` in production
  // (0138 moved it to column grants for app roles), so this is a best-effort check
  // that only warns: the credentials above are already valid either way.
  const { data: seeded, error: readError } = await admin
    .from('profiles')
    .select('username')
    .eq('id', userId)
    .maybeSingle()
  if (readError) {
    console.warn(`  ! could not read the profile to confirm @${username}: ${readError.message}`)
  } else if (seeded?.username !== username) {
    console.warn(`  ! the profile's username is @${seeded?.username ?? 'none'}, not @${username}; the app will ask for one`)
  }
}

main().catch((error: Error) => {
  console.error(error.message)
  process.exit(1)
})
