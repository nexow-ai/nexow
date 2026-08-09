#!/usr/bin/env node
/**
 * PULL — capture a published example into the repo folder.
 *
 *   bun run starter:pull --list                       # what the official account has published
 *   bun run starter:pull --slug world-clock --asset <uuid> --yes
 *   bun run starter:pull --yes                        # refresh every registered slug to its latest version
 *   bun run starter:pull --slug world-clock --dry-run # show what would change, write nothing
 *
 * This is the capture half of the loop (see starter/README.md): a widget is BUILT in
 * the app by the official account, iterated in a real conversation, then published with
 * its whole history — and this writes what came out the other side into
 * `starter/widgets/<slug>/`, which is what ships with the app.
 *
 * It deliberately copies the PUBLISHED payload rather than the author's local record:
 * those are the exact sanitized bytes every installer receives, so what a new user is
 * seeded with is byte-identical to what anyone installing from the marketplace gets.
 * No private field can leak into the bundle, because the payload never had one.
 *
 * The registry row (`widget_templates`) is upserted at the same time, so the database
 * and the folder agree about which asset each slug means.
 */

import { hashWidgetCode } from '../../app/widgets/db/codeHash'
import {
  manifestSlugs,
  readManifest,
  versionFileName,
  writeWidget,
  type AssetStamp,
  type ChatTurn,
  type PackWidget,
  type Template,
  type VersionEntry
} from './lib/pack'
import { confirmWrite, official, OFFICIAL_USERNAME, projectRef, service } from './lib/supa'

interface AssetRow {
  id: string
  kind: string
  root_id: string
  version: number
  author_id: string | null
  author_username: string
  origin_author_username: string
  title: string
  description: string
  category: string
  tags: unknown
  connectors: unknown
  payload: Record<string, unknown>
  published_at: string
}

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const listOnly = args.includes('--list')
const noRegistry = args.includes('--no-registry')

function arg(name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function log(msg: string) {
  console.log(dryRun ? `[dry-run] ${msg}` : msg)
}

/** Where this slug sits in the pack, for the registry row. Not fatal when absent: a
 *  widget can be pulled before it is placed. */
function placement(slug: string): { screen: string; sort: number } {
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

/** The published payload, turned into a folder. */
function toPackWidget(slug: string, row: AssetRow): PackWidget {
  const payload = row.payload ?? {}
  const rawVersions = Array.isArray(payload.versions) ? payload.versions : []
  if (!rawVersions.length) {
    throw new Error(`${slug}: asset ${row.id} carries no runnable version`)
  }

  const versions: VersionEntry[] = []
  const code = new Map<string, string>()
  rawVersions.forEach((raw, index) => {
    const v = raw as Record<string, unknown>
    const id = typeof v.id === 'string' ? v.id : ''
    const body = typeof v.code === 'string' ? v.code : ''
    if (!id || !body.trim()) return
    const file = versionFileName(versions.length)
    versions.push({
      id,
      file,
      createdAt: typeof v.createdAt === 'number' ? v.createdAt : Date.parse(row.published_at) || Date.now(),
      ...(typeof v.prompt === 'string' && v.prompt.trim() ? { prompt: v.prompt } : {}),
      ...(v.provenance && typeof v.provenance === 'object'
        ? { provenance: v.provenance as Record<string, unknown> }
        : {})
    })
    code.set(id, body)
    void index
  })
  if (!versions.length) throw new Error(`${slug}: every version in asset ${row.id} was empty`)

  const activeVersionId = typeof payload.activeVersionId === 'string'
    && versions.some((v) => v.id === payload.activeVersionId)
    ? (payload.activeVersionId as string)
    : versions[versions.length - 1]!.id

  const scope = (payload.scope ?? {}) as Record<string, unknown>
  const asset: AssetStamp = {
    id: row.id,
    rootId: row.root_id,
    version: row.version,
    ...(row.author_id ? { authorId: row.author_id } : {}),
    authorUsername: row.author_username || OFFICIAL_USERNAME,
    originAuthorUsername: row.origin_author_username || row.author_username || OFFICIAL_USERNAME,
    publishedAt: row.published_at
  }

  const template: Template = {
    slug,
    title: (typeof payload.title === 'string' && payload.title) || row.title,
    ...(row.description ? { description: row.description } : {}),
    ...(row.category ? { category: row.category } : {}),
    ...(strings(row.tags).length ? { tags: strings(row.tags) } : {}),
    ...(strings(row.connectors).length ? { connectors: strings(row.connectors) } : {}),
    scope: {
      versions: scope.versions === 'all' ? 'all' : 'latest',
      chat: scope.chat === true
    },
    activeVersionId,
    codeHash: hashWidgetCode(code.get(activeVersionId) ?? ''),
    asset,
    ...(payload.lineage && typeof payload.lineage === 'object'
      ? { lineage: payload.lineage as Record<string, unknown> }
      : {}),
    ...(Array.isArray(payload.history) ? { history: payload.history as Record<string, unknown>[] } : {}),
    versions
  }

  const chat: ChatTurn[] = Array.isArray(payload.chat) ? (payload.chat as ChatTurn[]) : []
  return { slug, template, chat, code }
}

async function main() {
  const admin = service()

  if (listOnly) {
    // Signing in proves the credentials work AND gives us the account id without
    // guessing at the username → profile mapping.
    const { userId } = await official()
    const { data, error } = await admin
      .from('marketplace_assets')
      .select('id, root_id, version, title, published_at, unlisted')
      .eq('kind', 'widget')
      .eq('author_id', userId)
      .order('published_at', { ascending: false })
      .limit(50)
    if (error) throw new Error(error.message)
    console.log(`Published widgets by @${OFFICIAL_USERNAME} on "${projectRef()}":\n`)
    for (const row of data ?? []) {
      const flag = row.unlisted ? ' (unlisted)' : ''
      console.log(`  ${row.id}  v${row.version}  ${row.published_at.slice(0, 10)}  ${row.title}${flag}`)
    }
    return
  }

  // What to pull: an explicit slug+asset, or every slug the registry already knows.
  const slug = arg('--slug')
  const assetId = arg('--asset')
  const targets: { slug: string; assetId?: string; rootId?: string }[] = []

  if (slug) {
    targets.push({ slug, ...(assetId ? { assetId } : {}) })
  } else {
    const { data, error } = await admin.from('widget_templates').select('slug, asset_id, root_id')
    if (error) throw new Error(error.message)
    if (!data?.length) {
      console.error('Nothing registered yet. Pull a first widget with --slug <slug> --asset <uuid>.')
      process.exit(1)
    }
    for (const row of data) targets.push({ slug: row.slug, rootId: row.root_id })
  }

  if (!dryRun && !noRegistry) confirmWrite('write widget_templates')

  for (const target of targets) {
    // With no explicit asset, take the newest version of the lineage — refreshing a
    // slug means "catch up with what has since been published", not "re-pull v1".
    let row: AssetRow | null = null
    if (target.assetId) {
      const { data, error } = await admin
        .from('marketplace_assets')
        .select('*')
        .eq('id', target.assetId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      row = data as AssetRow | null
    } else if (target.rootId) {
      const { data, error } = await admin
        .from('marketplace_assets')
        .select('*')
        .eq('root_id', target.rootId)
        .order('version', { ascending: false })
        .limit(1)
      if (error) throw new Error(error.message)
      row = (data?.[0] as AssetRow | undefined) ?? null
    }
    if (!row) {
      console.error(`  ✗ ${target.slug}: no asset found`)
      process.exitCode = 1
      continue
    }
    if (row.kind !== 'widget') {
      console.error(`  ✗ ${target.slug}: asset ${row.id} is a ${row.kind}, not a widget`)
      process.exitCode = 1
      continue
    }

    const widget = toPackWidget(target.slug, row)
    const chatNote = widget.chat.length ? `${widget.chat.length} turns` : 'NO CONVERSATION'
    log(`${target.slug}: v${row.version}, ${widget.template.versions.length} versions, ${chatNote}`)
    if (!widget.chat.length) {
      console.warn(`    ! published without its conversation — republish with visibility "public"`)
    }
    if (dryRun) continue

    writeWidget(widget)

    if (!noRegistry) {
      const where = placement(target.slug)
      const { error } = await admin.from('widget_templates').upsert({
        slug: target.slug,
        asset_id: row.id,
        root_id: row.root_id,
        version: row.version,
        code_hash: widget.template.codeHash,
        screen: where.screen,
        sort: where.sort,
        starter: true,
        enabled: true
      })
      if (error) throw new Error(`${target.slug}: ${error.message}`)
    }
    console.log(`  ✓ ${target.slug}`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
