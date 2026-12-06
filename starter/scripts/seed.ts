#!/usr/bin/env node
/**
 * SEED — apply this folder to a Supabase project.
 *
 *   bun run starter:seed --ensure-account --yes   # create the official account, then seed
 *   bun run starter:seed --yes                    # publish anything missing or changed
 *   bun run starter:seed --dry-run                # diff the folder against the project
 *   bun run starter:seed --slug world-clock --yes # one widget
 *   bun run starter:seed --announce --yes         # also post each publish to the feed
 *   bun run starter:seed --no-stamp --yes         # scratch project: don't rewrite the folder
 *
 * It applies the pack (starter/widgets, registered `starter = true`) AND the template
 * library (starter/templates, registered `starter = false`: in the Templates menu, never
 * seeded into a new account). A folder's `cover.jpg` becomes the listing's cover —
 * uploaded to the official account's public media folder and published as `media[0]`;
 * a cover added or changed on an already published template is set on that listing the
 * way the app's own listing editor does it (`updateListing`), without a new version.
 *
 * The folder is the source of truth; this makes a project agree with it. Production is
 * seeded by publishing from the app itself and capturing with `starter:pull`; this is
 * what brings a dev, staging or fresh local project up to the same pack.
 *
 * IDEMPOTENT BY CONSTRUCTION. A slug whose registered `code_hash` matches the folder is
 * skipped entirely — no republish, no new version, no duplicate card. A slug whose code
 * HAS changed is published as the next version of its existing lineage (parent = the
 * registered asset), which is exactly what an author updating their own widget does.
 *
 * It publishes through the ordinary `publish_marketplace_asset` RPC as the official
 * account, never as the service role: a starter widget is an ordinary published widget,
 * and the day it stops going through the same door is the day it starts drifting from
 * what everyone else's publishes do.
 */

import {
  coverObjectPath,
  isLibrarySlug,
  librarySlugs,
  manifestSlugs,
  presentSlugs,
  readCover,
  readManifest,
  readWidget,
  stampAsset,
  type PackWidget
} from './lib/pack'
import {
  confirmWrite,
  ensureOfficialAccount,
  official,
  officialProfileId,
  OFFICIAL_USERNAME,
  projectRef,
  publicClient,
  service
} from './lib/supa'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const announce = args.includes('--announce')
const ensureAccount = args.includes('--ensure-account')
/** Seed a scratch project without rewriting the committed folder's asset stamps. */
const noStamp = args.includes('--no-stamp')

function arg(name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

function log(msg: string) {
  console.log(dryRun ? `[dry-run] ${msg}` : msg)
}

/** `profile_posts_artifact_len`: the backing post's artifact, as text, is capped here (bytes). */
const ARTIFACT_MAX_CHARS = 1_500_000

/**
 * The publish payload: the artifact as the app would send it.
 *
 * The examples exist to be taken apart: every version's code and the conversation that
 * produced it. A long-lived widget can outgrow the backing post's artifact cap, though,
 * and then only its active version is published — the folder, and the workspaces seeded
 * from it, keep the whole rail.
 */
function payloadFor(widget: PackWidget): Record<string, unknown> {
  const full = artifactFor(widget, 'all')
  if (JSON.stringify(full).length <= ARTIFACT_MAX_CHARS) return full
  console.log(`    ${widget.slug}: over the ${ARTIFACT_MAX_CHARS}-character artifact cap — publishing the active version only`)
  return artifactFor(widget, 'latest')
}

function artifactFor(widget: PackWidget, versions: 'all' | 'latest'): Record<string, unknown> {
  const { template, code, chat } = widget
  const published =
    versions === 'latest' ? template.versions.filter((v) => v.id === template.activeVersionId) : template.versions
  const ids = new Set(published.map((v) => v.id))
  const turns = versions === 'latest' ? chat.filter((t) => !t.versionId || ids.has(t.versionId)) : chat
  return {
    kind: 'widget',
    title: template.title,
    activeVersionId: template.activeVersionId,
    versions: published.map((v) => ({
      id: v.id,
      prompt: v.prompt ?? '',
      code: code.get(v.id) ?? '',
      createdAt: v.createdAt,
      ...(v.provenance ? { provenance: v.provenance } : {})
    })),
    scope: { versions, chat: true },
    ...(turns.length ? { chat: turns } : {}),
    ...(template.lineage ? { lineage: template.lineage } : {}),
    ...(template.history?.length ? { history: template.history } : {}),
    ...(template.connectors?.length ? { connectors: template.connectors } : {}),
    ...(template.description ? { description: template.description } : {}),
    ...(template.category ? { category: template.category } : {}),
    ...(template.tags?.length ? { tags: template.tags } : {})
  }
}

/**
 * Publish one asset, waiting out the rate limiter.
 *
 * Every publish writes a backing post (that is how an asset gets its social surface —
 * migration 0109), and `profile_posts` is capped at FOUR INSERTS PER MINUTE by the
 * community rate guard. A ten-widget pack therefore cannot be published in one breath,
 * and the fifth call fails with `rate_limited` through no fault of the payload.
 *
 * So: sleep past the window and try again rather than making the operator re-run and
 * guess which half landed. The guard's window is a minute, hence 65s.
 *
 * The same guard also caps FORTY posts an hour, which a pack plus a library of a
 * hundred-odd templates goes straight through. Retrying for a little over an hour
 * rides that window out too, so a full seed finishes unattended instead of failing
 * every template after the fortieth.
 */
async function publish(
  client: NonNullable<Awaited<ReturnType<typeof official>>['client']>,
  params: Record<string, unknown>
): Promise<{ data: unknown; error: { message: string } | null }> {
  for (let attempt = 0; ; attempt++) {
    const result = await client.rpc('publish_marketplace_asset', params as never)
    if (!result.error || !/rate_limited/i.test(result.error.message) || attempt >= 60) return result
    process.stdout.write('    rate limited — waiting 65s\n')
    await new Promise((r) => setTimeout(r, 65_000))
  }
}

/** The public bucket covers are uploaded to — the one all public user media lives in. */
const MEDIA_BUCKET = 'profile-posts'

/** Library templates sort after the whole pack; the menu breaks the tie by slug. */
const LIBRARY_SORT = 1000

/** A listing gallery as the publish RPC and the app read it: `[{ type, url }]`. */
type Media = { type: 'image' | 'video'; url: string; caption?: string }[]

function firstMediaUrl(value: unknown): string {
  const first = Array.isArray(value) ? value[0] : null
  return first && typeof first === 'object' && typeof (first as { url?: unknown }).url === 'string'
    ? (first as { url: string }).url
    : ''
}

/**
 * Upload a cover as the official account. Content-addressed (see coverObjectPath), so
 * an object that is already there IS this cover and is left alone.
 */
async function uploadCover(
  client: NonNullable<Awaited<ReturnType<typeof official>>['client']>,
  path: string,
  bytes: Buffer
): Promise<void> {
  const { error } = await client.storage
    .from(MEDIA_BUCKET)
    .upload(path, bytes, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false })
  if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`cover upload failed: ${error.message}`)
}

/** Where this slug sits in the pack, for the registry row. */
function placementOf(slug: string): { screen: string; sort: number } {
  if (isLibrarySlug(slug)) return { screen: '', sort: LIBRARY_SORT }
  const manifest = readManifest()
  let sort = 0
  for (const screen of manifest.screens) {
    for (const widget of screen.widgets) {
      if (widget.slug === slug) return { screen: screen.key, sort }
      sort++
    }
  }
  return { screen: '', sort: manifestSlugs(manifest).length }
}

async function main() {
  const only = arg('--slug')
  const slugs = only ? [only] : [...presentSlugs(), ...librarySlugs()]
  if (!slugs.length) {
    console.error('starter/widgets is empty — nothing to seed. Capture a widget with `starter:pull` first.')
    process.exit(1)
  }

  // Placed but not yet captured: worth saying out loud, since the seeded workspace
  // will simply be missing that box and nobody would know why.
  const missing = manifestSlugs().filter((slug) => !presentSlugs().includes(slug))
  if (missing.length) console.warn(`! manifest lists ${missing.length} slug(s) with no folder: ${missing.join(', ')}`)

  console.log(`Project: ${projectRef()}`)
  if (ensureAccount) {
    confirmWrite('create the official account')
    if (!dryRun) await ensureOfficialAccount()
  }

  const admin = service()
  const { data: registry, error: registryError } = await admin
    .from('widget_templates')
    .select('slug, asset_id, root_id, version, code_hash, starter')
  if (registryError) throw new Error(registryError.message)
  const registered = new Map((registry ?? []).map((row) => [row.slug, row]))

  // What each registered listing shows as its cover today, read like any visitor would.
  const galleries = new Map<string, unknown>()
  const assetIds = (registry ?? []).map((row) => row.asset_id)
  for (let i = 0; i < assetIds.length; i += 100) {
    const { data, error } = await publicClient()
      .from('marketplace_assets')
      .select('id, media')
      .in('id', assetIds.slice(i, i + 100))
    if (error) throw new Error(`could not read listing covers: ${error.message}`)
    for (const row of data ?? []) galleries.set(row.id, row.media)
  }

  // The cover each folder asks for, by its content — known before anything is written,
  // so the drift check below can compare it with what the listing already shows.
  const officialId = await officialProfileId()
  const covers = new Map<string, { path: string; bytes: Buffer; media: Media }>()
  for (const slug of slugs) {
    const bytes = readCover(slug)
    if (!bytes) continue
    const path = coverObjectPath(officialId, slug, bytes)
    const url = admin.storage.from(MEDIA_BUCKET).getPublicUrl(path).data.publicUrl
    covers.set(slug, { path, bytes, media: [{ type: 'image', url }] })
  }

  const codeChanged = (slug: string) => registered.get(slug)?.code_hash !== readWidget(slug).template.codeHash
  const coverChanged = (slug: string) => {
    const want = covers.get(slug)?.media[0]?.url
    const row = registered.get(slug)
    return !!want && !!row && firstMediaUrl(galleries.get(row.asset_id)) !== want
  }
  const flagChanged = (slug: string) => {
    const row = registered.get(slug)
    return !!row && row.starter !== !isLibrarySlug(slug)
  }

  // Nothing to do at all? Say so before demanding --yes for a no-op.
  const pending = slugs.filter((slug) => codeChanged(slug) || coverChanged(slug) || flagChanged(slug))
  if (!pending.length) {
    console.log(`  ✓ all ${slugs.length} template(s) already match this project`)
    return
  }
  if (!dryRun) confirmWrite(`apply ${pending.length} template(s)`)

  const { client } = dryRun ? { client: null } : await official()

  for (const slug of slugs) {
    const widget = readWidget(slug)
    const existing = registered.get(slug)
    const cover = covers.get(slug)
    const starter = !isLibrarySlug(slug)

    if (!codeChanged(slug)) {
      if (!coverChanged(slug) && !flagChanged(slug)) {
        console.log(`  · ${slug} unchanged`)
        continue
      }
      // Same code: nothing to version. Only how the listing is presented, or whether
      // the pack includes it, has moved.
      if (coverChanged(slug) && cover && existing) {
        log(`${slug}: set cover on ${existing.asset_id}`)
        if (!dryRun && client) {
          await uploadCover(client, cover.path, cover.bytes)
          // Exactly what the app's listing editor does (useMarketplaceAssets.updateListing):
          // the author patching `media`, one of the columns 0137 leaves writable.
          const { data, error } = await client
            .from('marketplace_assets')
            .update({ media: cover.media })
            .eq('id', existing.asset_id)
            .select('id')
          if (error || !data?.length) throw new Error(`${slug}: could not set the cover — ${error?.message ?? 'no row updated'}`)
        }
      }
      if (flagChanged(slug)) {
        log(`${slug}: starter → ${starter}`)
        if (!dryRun) {
          const { error } = await admin.from('widget_templates').update({ starter }).eq('slug', slug)
          if (error) throw new Error(`${slug}: ${error.message}`)
        }
      }
      if (!dryRun) console.log(`  ✓ ${slug} updated`)
      continue
    }

    const parentId = existing?.asset_id ?? null
    log(`${slug}: ${parentId ? `new version of ${parentId}` : 'first publish'} (${widget.template.versions.length} versions, ${widget.chat.length} turns${cover ? ', cover' : ''}${starter ? '' : ', library'})`)
    if (dryRun || !client) continue

    if (cover) await uploadCover(client, cover.path, cover.bytes)

    const { data, error } = await publish(client, {
      p_kind: 'widget',
      p_payload: payloadFor(widget),
      p_description: widget.template.description ?? '',
      p_category: widget.template.category ?? 'other',
      p_tags: widget.template.tags ?? [],
      p_connectors: widget.template.connectors ?? [],
      p_parent_id: parentId,
      p_source_post_id: null,
      p_body: null,
      // Off by default: seeding a staging project should not spray ten posts into its
      // feed. The production pack is announced when it is published from the app.
      p_share_to_feed: announce,
      p_list_in_marketplace: true,
      p_visibility: 'public',
      p_price_usdc: 0,
      p_seller_wallet: null,
      p_media: cover?.media ?? [],
      p_subcategory: '',
      p_royalty_bps: 0
    })
    if (error) throw new Error(`${slug}: ${error.message}`)
    const row = Array.isArray(data) ? data[0] : null
    if (!row?.asset_id) throw new Error(`${slug}: publish returned no asset`)

    const where = placementOf(slug)
    const { error: upsertError } = await admin.from('widget_templates').upsert({
      slug,
      asset_id: row.asset_id,
      root_id: row.root_id,
      version: row.version,
      code_hash: widget.template.codeHash,
      screen: where.screen,
      sort: where.sort,
      starter,
      enabled: true
    })
    if (upsertError) throw new Error(`${slug}: ${upsertError.message}`)

    // Write the stamp back into the folder, so the COMMITTED pack carries the
    // provenance every seeded copy inherits. Only the canonical project should be
    // committed — `--no-stamp` is for seeding a scratch project without touching the
    // repo (its ids are resolved at runtime from widget_templates anyway).
    if (!noStamp) {
      stampAsset(slug, {
        id: row.asset_id,
        rootId: row.root_id,
        version: row.version,
        authorUsername: OFFICIAL_USERNAME,
        originAuthorUsername: OFFICIAL_USERNAME,
        publishedAt: row.published_at
      })
    }
    console.log(`  ✓ ${slug} → ${row.asset_id} v${row.version}`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
