#!/usr/bin/env node
/**
 * Push the billing catalog from app/billing/plans.ts to Stripe — the Stripe
 * equivalent of `supabase db push`: declarative config in the repo, applied to
 * the remote account with idempotent upserts.
 *
 *   bun run stripe:push             # upsert Products/Prices + patch .env price IDs
 *   bun run stripe:push --dry-run   # preview: reads Stripe, writes nothing (no .env write)
 *   bun run stripe:push --no-env    # push to Stripe only (e.g. CI → wrangler secrets)
 *   bun run stripe:push --yes       # required when STRIPE_SECRET_KEY is sk_live_*
 *
 * --dry-run still READS the Stripe API (that's how it diffs the remote catalog against
 * this repo); it just performs no create/update. Re-running after a push is a no-op.
 *
 * Requires STRIPE_SECRET_KEY in .env or the environment. Whichever key is set decides
 * which account is targeted — sk_test_* → test catalog, sk_live_* → live catalog.
 */

import { config } from 'dotenv'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import Stripe from 'stripe'
import {
  CREDIT_PACKS,
  PAID_PLANS,
  STRIPE_CATALOG_VERSION,
  creditPackLookupKey,
  creditPackProductName,
  packCredits,
  priceEnvKey,
  subscriptionLookupKey,
  subscriptionPriceCents,
  SUBSCRIPTION_PRICING,
  type BillingInterval
} from '../app/billing/plans'
import { resolveMarginPct } from '../app/billing/pricing'

const API_VERSION = '2026-06-24.dahlia' as const
const ROOT = resolve(import.meta.dirname, '..')
const ENV_PATH = resolve(ROOT, '.env')

config({ path: ENV_PATH })

const dryRun = process.argv.includes('--dry-run')
const skipEnv = process.argv.includes('--no-env')
const confirmLive = process.argv.includes('--yes')

function log(msg: string) {
  console.log(dryRun ? `[dry-run] ${msg}` : msg)
}

function ok(msg: string) {
  console.log(dryRun ? `[dry-run] ✓ ${msg}` : `  ✓ ${msg}`)
}

function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY?.trim()
  if (!key) {
    console.error('STRIPE_SECRET_KEY is unset. Add it to .env or export it before running.')
    process.exit(1)
  }
  return new Stripe(key, { apiVersion: API_VERSION })
}

function stripeMode(key: string): 'test' | 'live' {
  return key.startsWith('sk_live_') ? 'live' : 'test'
}

async function findProductByMetadata(
  stripe: Stripe,
  metadata: Record<string, string>
): Promise<Stripe.Product | undefined> {
  let startingAfter: string | undefined
  for (;;) {
    const page = await stripe.products.list({ active: true, limit: 100, starting_after: startingAfter })
    const hit = page.data.find((p) =>
      Object.entries(metadata).every(([k, v]) => p.metadata[k] === v)
    )
    if (hit) return hit
    if (!page.has_more || page.data.length === 0) return undefined
    startingAfter = page.data.at(-1)!.id
  }
}

/**
 * Upsert a Product.
 *
 * `match` is the product's IDENTITY and must contain only STABLE keys (e.g. nexow_pack_id) —
 * never a derived value like nexow_credits, which moves with the margin. Matching on a derived
 * value means a margin change stops recognising the existing product and silently creates a
 * duplicate. `metadata` is the desired end state and is rewritten in place on drift.
 */
async function ensureProduct(
  stripe: Stripe,
  params: {
    name: string
    description?: string
    match: Record<string, string>
    metadata: Record<string, string>
  }
): Promise<Stripe.Product> {
  const existing = await findProductByMetadata(stripe, params.match)
  if (existing) {
    const metadataDrift = Object.entries(params.metadata).some(([k, v]) => existing.metadata[k] !== v)
    const needsUpdate =
      existing.name !== params.name ||
      (params.description && existing.description !== params.description) ||
      metadataDrift
    if (needsUpdate) {
      log(`update product ${existing.id} (${params.name})`)
      if (!dryRun) {
        const updated = await stripe.products.update(existing.id, {
          name: params.name,
          description: params.description,
          metadata: params.metadata
        })
        ok(`product ${updated.id} (${params.name})`)
        return updated
      }
    } else {
      ok(`product ${existing.id} (${params.name})`)
    }
    return existing
  }

  log(`create product (${params.name})`)
  if (dryRun) {
    return { id: 'prod_dry_run', object: 'product', metadata: params.metadata } as Stripe.Product
  }
  const created = await stripe.products.create({
    name: params.name,
    description: params.description,
    metadata: params.metadata
  })
  ok(`product ${created.id} (${params.name})`)
  return created
}

async function findPriceByLookupKey(stripe: Stripe, lookupKey: string): Promise<Stripe.Price | undefined> {
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 })
  return data[0]
}

async function ensurePrice(
  stripe: Stripe,
  params: {
    productId: string
    unitAmount: number
    lookupKey: string
    recurring?: { interval: 'month' | 'year' }
    metadata: Record<string, string>
  }
): Promise<Stripe.Price> {
  const existing = await findPriceByLookupKey(stripe, params.lookupKey)
  // A Price's product is immutable, so a price hanging off the wrong product can't be
  // patched — it has to be retired and recreated under the right one.
  const existingProductId =
    typeof existing?.product === 'string' ? existing.product : existing?.product?.id
  const sameProduct = existingProductId === params.productId
  if (existing && existing.unit_amount === params.unitAmount && sameProduct) {
    ok(`price ${existing.id} (${params.lookupKey} → ${params.unitAmount}¢)`)
    return existing
  }

  if (existing) {
    const why = sameProduct
      ? `${existing.unit_amount}¢ → ${params.unitAmount}¢`
      : `reattach to ${params.productId}`
    log(`deactivate price ${existing.id} (${params.lookupKey}: ${why})`)
    if (!dryRun) await stripe.prices.update(existing.id, { active: false })
  }

  log(`create price ${params.lookupKey} (${params.unitAmount}¢)`)
  if (dryRun) {
    return { id: `price_dry_run_${params.lookupKey}`, object: 'price' } as Stripe.Price
  }
  const created = await stripe.prices.create({
    product: params.productId,
    currency: 'usd',
    unit_amount: params.unitAmount,
    lookup_key: params.lookupKey,
    // lookup_keys are unique per account, so the archived price above still holds this one.
    // transfer_lookup_key moves it onto the replacement instead of erroring on collision.
    transfer_lookup_key: true,
    recurring: params.recurring,
    metadata: params.metadata
  })
  ok(`price ${created.id} (${params.lookupKey} → ${params.unitAmount}¢)`)
  return created
}

async function syncSubscriptions(stripe: Stripe): Promise<Record<string, string>> {
  const env: Record<string, string> = {}
  const intervals: BillingInterval[] = ['monthly', 'yearly']

  for (const plan of PAID_PLANS) {
    const { name } = SUBSCRIPTION_PRICING[plan]
    const identity = {
      nexow_catalog: 'subscription',
      nexow_plan: plan,
      nexow_catalog_version: STRIPE_CATALOG_VERSION
    }
    const product = await ensureProduct(stripe, {
      name,
      description: `${name} membership — Nexow AI credits and platform features.`,
      match: identity,
      metadata: identity
    })

    for (const interval of intervals) {
      const unitAmount = subscriptionPriceCents(plan, interval)
      const lookupKey = subscriptionLookupKey(plan, interval)
      const price = await ensurePrice(stripe, {
        productId: product.id,
        unitAmount,
        lookupKey,
        recurring: { interval: interval === 'monthly' ? 'month' : 'year' },
        metadata: {
          nexow_catalog: 'subscription',
          nexow_plan: plan,
          nexow_interval: interval,
          nexow_catalog_version: STRIPE_CATALOG_VERSION
        }
      })
      env[priceEnvKey(plan, interval)] = price.id
    }
  }

  return env
}

async function syncCreditPacks(stripe: Stripe): Promise<void> {
  // Credit grants are derived at the deployment margin; the Stripe catalog only records
  // them for reference (fulfillment stamps the exact amount into each Checkout session).
  const margin = resolveMarginPct(process.env.NUXT_PUBLIC_CREDIT_MARGIN_PCT)
  for (const pack of CREDIT_PACKS) {
    const credits = packCredits(pack, margin)
    const name = creditPackProductName(credits)
    // Identity is the pack SLUG only. nexow_credits is derived from the margin and moves
    // with it, so it must stay out of the match or a margin change orphans the product.
    const identity = {
      nexow_catalog: 'credit_pack',
      nexow_pack_id: pack.id,
      nexow_catalog_version: STRIPE_CATALOG_VERSION
    }
    const metadata = { ...identity, nexow_credits: String(credits) }
    const product = await ensureProduct(stripe, {
      name,
      description: 'One-time Nexow AI credit top-up. Credits expire after ~12 months.',
      match: identity,
      metadata
    })

    await ensurePrice(stripe, {
      productId: product.id,
      unitAmount: pack.priceCents,
      lookupKey: creditPackLookupKey(pack.id),
      metadata
    })
  }
}

/** Merge subscription price IDs into .env (create keys if missing). */
function patchEnvPriceIds(updates: Record<string, string>): { changed: string[]; path: string } {
  const changed: string[] = []
  let content = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8') : ''

  for (const [key, value] of Object.entries(updates)) {
    const line = `${key}=${value}`
    const re = new RegExp(`^${key}=.*$`, 'm')
    if (re.test(content)) {
      const prev = content.match(re)?.[0]
      if (prev !== line) {
        content = content.replace(re, line)
        changed.push(key)
      }
    } else {
      const anchor = content.match(/^STRIPE_WEBHOOK_SECRET=.*$/m)
      if (anchor) {
        content = content.replace(anchor[0], `${anchor[0]}\n${line}`)
      } else {
        content = `${content.trimEnd()}\n${line}\n`
      }
      changed.push(key)
    }
  }

  if (changed.length > 0 && !content.endsWith('\n')) content += '\n'
  if (changed.length > 0) writeFileSync(ENV_PATH, content)
  return { changed, path: ENV_PATH }
}

function printSummary(subscriptionEnv: Record<string, string>) {
  if (skipEnv || dryRun) {
    console.log('\n# Subscription price IDs (STRIPE_PRICE_* for checkout):')
    for (const key of Object.keys(subscriptionEnv).sort()) {
      console.log(`${key}=${subscriptionEnv[key]}`)
    }
    if (dryRun) console.log('\n(dry run — nothing pushed to Stripe, .env not modified)')
    else if (skipEnv) console.log('\n(--no-env — .env not modified; copy IDs to wrangler secrets if needed)')
    return
  }

  const { changed, path } = patchEnvPriceIds(subscriptionEnv)
  if (changed.length > 0) {
    console.log(`\nUpdated ${path} (${changed.length} price ID${changed.length === 1 ? '' : 's'}): ${changed.join(', ')}`)
  } else {
    console.log(`\n.env price IDs already up to date (${path})`)
  }

  console.log('\nCredit packs pushed as one-time Products/Prices (lookup_key nexow_pack_*).')
  console.log('Checkout still uses inline price_data for packs — no extra env vars needed.')
  console.log('\nProduction: wrangler secret put STRIPE_PRICE_SUPPORTER_MONTHLY (etc.) with the same IDs.')
}

async function main() {
  const key = process.env.STRIPE_SECRET_KEY?.trim()
  if (!key) {
    console.error('STRIPE_SECRET_KEY is unset. Add it to .env or export it before running.')
    process.exit(1)
  }

  const mode = stripeMode(key)
  if (mode === 'live' && !confirmLive && !dryRun) {
    console.error('Refusing to push to LIVE Stripe without --yes (use test keys locally: sk_test_...)')
    process.exit(1)
  }

  console.log(`Pushing Stripe catalog → ${mode} account${dryRun ? ' (dry run)' : ''}…`)
  console.log(`Source: app/billing/plans.ts\n`)

  const stripe = getStripe()
  const subscriptionEnv = await syncSubscriptions(stripe)
  await syncCreditPacks(stripe)

  printSummary(subscriptionEnv)
  if (!dryRun) console.log('\nDone.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
