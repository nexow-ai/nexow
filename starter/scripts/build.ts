#!/usr/bin/env node
/**
 * BUILD — generate the ten examples through the app's real codegen loop.
 *
 *   bun run starter:build                       # every brief that has no folder yet
 *   bun run starter:build --slug weather-forecast --force
 *   bun run starter:build --model claude-opus-4-8
 *
 * This is the same loop the app runs: `runWidgetToolLoop` with `WIDGET_CHAT_SYSTEM`,
 * `WIDGET_CHAT_TOOLS` and the concurrent verifier — the identical module the Nitro
 * route and the browser's BYOK path both drive. Same contract, same tools, same repair
 * rounds. What is different is only the shell around it: no HTTP stream, no credit
 * ledger, no browser. So the widgets are genuinely model-built and the transcript is a
 * genuine transcript, rather than something hand-written to look like one.
 *
 * BUILT WITH NOTHING CONNECTED, deliberately: `providers` is empty, which is exactly
 * what a brand-new account has. The model is told so, and what it writes therefore runs
 * on someone's first day. That is the whole constraint the pack has to meet.
 *
 * The tool executors mirror server/api/widgets/generate.post.ts, reading the reference
 * docs and the public-API directory straight off disk instead of through Nitro's server
 * assets — the same files, one less layer.
 *
 * Needs NUXT_ANTHROPIC_API_KEY in .env. Writes only to `starter/widgets/<slug>/`;
 * publishing is `starter:seed`, and it is a separate, explicit step.
 */

import Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { BRIEFS, type StarterBrief } from '../briefs'
import { CODEGEN_MAX_TOKENS, DEFAULT_CODEGEN_MODEL } from '../../app/codegen/config'
import { WIDGET_CHAT_SYSTEM, buildGenerationPrompt, lintWidgetCode } from '../../app/codegen/widgetPrompt'
import { WIDGET_CHAT_TOOLS, runWidgetToolLoop, type ChatTurn } from '../../app/codegen/widgetToolLoop'
import {
  formatProbeFailure,
  formatProbeResult,
  probeRequestFrom,
  unprobedHttpUrls,
  writeWidgetToolResult
} from '../../app/codegen/probe'
import { formatApiSearchResults, searchPublicApis } from '../../app/codegen/publicApiSearch'
import { hashWidgetCode } from '../../app/widgets/db/codeHash'
import { publishableHistory } from '../../app/widgets/history'
import { presentSlugs, versionFileName, widgetDir, writeWidget, type ChatTurn as PackTurn, type PackWidget, type Template, type VersionEntry } from './lib/pack'
import { OFFICIAL_USERNAME } from './lib/supa'

const ROOT = resolve(import.meta.dirname, '../..')
config({ path: resolve(ROOT, '.env') })

const DOCS = resolve(ROOT, 'app/assets/connections/docs')
const PUBLIC_APIS = resolve(ROOT, 'app/assets/connections/public_apis_directory.json')
/** Same cap the Nitro route applies to a reference doc before feeding it back. */
const MAX_DOC_CHARS = 60000

const args = process.argv.slice(2)
const force = args.includes('--force')

function arg(name: string, fallback: string): string {
  const i = args.indexOf(name)
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback
}

const MODEL = arg('--model', DEFAULT_CODEGEN_MODEL)

function need(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    console.error(`${name} is unset. Add it to .env or export it before running.`)
    process.exit(1)
  }
  return value
}

// ---------------------------------------------------------------------------
// Tool executors — the route's, reading from disk
// ---------------------------------------------------------------------------

/** Every reference doc under a venue's folder, as get_venue_doc paths. */
function docPaths(venue: string): string[] {
  const dir = resolve(DOCS, venue)
  if (!existsSync(dir)) return []
  const out: string[] = []
  const walk = (rel: string) => {
    for (const entry of readdirSync(resolve(dir, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(next)
      else if (entry.name.endsWith('.md')) out.push(`${venue}/${next}`)
    }
  }
  walk('')
  return out.sort()
}

function docIndexFor(venues: string[]): { id: string; name: string; paths: string[] }[] {
  return venues
    .map((venue) => ({ id: venue, name: venue.replace(/_/g, ' '), paths: docPaths(venue) }))
    .filter((d) => d.paths.length)
}

/** One build's tool executor. Keeps its own probed-URL list, like the route does. */
function makeExecutor(allowed: Set<string>, onCode: (code: string) => void) {
  const probed: string[] = []
  let probeWarned = false
  return async (name: string, input: Record<string, unknown>): Promise<string> => {
    if (name === 'write_widget') {
      const code = String((input as { code?: unknown })?.code ?? '')
      if (code.trim()) onCode(code)
      const unprobed = unprobedHttpUrls(code, probed)
      const result = writeWidgetToolResult(unprobed, probeWarned)
      if (unprobed.length) probeWarned = true
      return result
    }
    if (name === 'probe_url') {
      const req = probeRequestFrom(input)
      probed.push(req.url)
      try {
        // The runtime proxy's shape, minus its SSRF guards: this runs on a
        // developer's machine against URLs a human chose, not on a server against
        // URLs a stranger did. POST included, so a SPARQL/Overpass query is
        // verifiable here exactly as it is in the app.
        const res = await fetch(req.url, {
          method: req.method ?? 'GET',
          headers: { 'user-agent': 'nexow-starter-build/1.0 (+https://nexow.ai)', ...(req.headers ?? {}) },
          ...(req.body == null ? {} : { body: req.body }),
          signal: AbortSignal.timeout(30000)
        })
        const text = await res.text()
        let data: unknown = null
        try {
          data = JSON.parse(text)
        } catch {
          data = null
        }
        return formatProbeResult({ status: res.status, data, text })
      } catch (err) {
        return formatProbeFailure(err)
      }
    }
    if (name === 'search_public_apis') {
      const query = String((input as { query?: unknown })?.query ?? '')
      const { apis } = JSON.parse(readFileSync(PUBLIC_APIS, 'utf8')) as { apis: Parameters<typeof searchPublicApis>[0] }
      return formatApiSearchResults(query, searchPublicApis(apis, query))
    }
    if (name !== 'get_venue_doc') return `Unknown tool: ${name}`
    const path = String(input?.path ?? '')
    if (!allowed.has(path)) return `Document '${path}' is not available.`
    const file = resolve(DOCS, path)
    if (!existsSync(file)) return `Document '${path}' not found.`
    const text = readFileSync(file, 'utf8')
    return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n…(truncated)` : text
  }
}

// ---------------------------------------------------------------------------

interface BuiltVersion {
  id: string
  code: string
  prompt: string
  createdAt: number
}

async function build(brief: StarterBrief, client: Anthropic): Promise<PackWidget> {
  const index = docIndexFor(brief.venues)
  const allowed = new Set(index.flatMap((d) => d.paths))
  const history: ChatTurn[] = []
  const chat: PackTurn[] = []
  const versions: BuiltVersion[] = []
  let previousCode = ''

  for (const [turn, text] of brief.turns.entries()) {
    // Turn one carries the context block the composer builds (no providers — a new
    // account has none — plus the reference index). Later turns are what the user
    // typed, because the loop replays the whole thread.
    const content = turn === 0
      ? buildGenerationPrompt({ prompt: text, docIndex: index })
      // No file tools here, so a follow-up would otherwise have nothing to edit: hand it the
      // current module and let it rewrite via write_widget. (The recorded chat keeps `text`.)
      : previousCode
        ? `${text}\n\nThe widget's current code (index.js), rewrite it whole with write_widget:\n\`\`\`js\n${previousCode}\n\`\`\``
        : text
    history.push({ role: 'user', content })
    const at = Date.now()
    chat.push({ role: 'user', content: text, at, authorUsername: OFFICIAL_USERNAME })

    let captured = ''
    process.stdout.write(`    turn ${turn + 1}/${brief.turns.length} `)
    const reply = await runWidgetToolLoop({
      client: client as never,
      model: MODEL,
      maxTokens: CODEGEN_MAX_TOKENS,
      system: WIDGET_CHAT_SYSTEM,
      userContent: content,
      history,
      // ponytail: the executor serves no file tools (list/read/edit/write/delete/move_file,
      // added with multi-file editing), so offer only what it can answer — follow-up turns
      // then rewrite via write_widget. Implement the file tools here if multi-file examples are wanted.
      tools: WIDGET_CHAT_TOOLS.filter((t) => !/_file$/.test(t.name)),
      executeTool: makeExecutor(allowed, (code) => { captured = code }),
      // The same in-turn verifier the app runs: lint the module and probe its
      // endpoints while the model is still writing, then spend a repair round on
      // whatever was real.
      verify: { lint: (code) => lintWidgetCode(code) },
      onDelta: () => {},
      onToolStart: ({ name }) => process.stdout.write(name === 'probe_url' ? '?' : '·'),
      maxRounds: 6
    })
    history.push({ role: 'assistant', content: reply })
    chat.push({
      role: 'assistant',
      content: reply.trim(),
      at: Date.now(),
      authorUsername: OFFICIAL_USERNAME,
      ...(captured.trim() ? { versionId: `v${versions.length + 1}` } : {})
    })
    if (captured.trim()) {
      previousCode = captured
      versions.push({
        id: `v${versions.length + 1}`,
        code: captured,
        prompt: text,
        createdAt: Date.now()
      })
      process.stdout.write(' ✓\n')
    } else {
      process.stdout.write(' (no code)\n')
    }
  }

  if (!versions.length) throw new Error(`${brief.slug}: the model never wrote a widget`)
  const active = versions[versions.length - 1]!
  const lint = lintWidgetCode(previousCode)
  if (lint.length) console.warn(`    ! lint: ${lint.join(' · ')}`)
  // A module that does not PARSE is not a widget — it cannot render, cannot be opened
  // in the app, and `starter:seed` would happily publish it. This used to be printed as
  // a warning and then written out with a ✓ (a stray apostrophe inside a single-quoted
  // string shipped exactly that way), so the build now refuses the slug instead. Every
  // other lint issue stays a warning: those are judgement calls, this one is not.
  if (lint.some((issue) => issue.startsWith('The widget code is not valid JavaScript'))) {
    throw new Error(`${brief.slug}: the final version does not parse — ${lint[0]}`)
  }

  const entries: VersionEntry[] = versions.map((v, i) => ({
    id: v.id,
    file: versionFileName(i),
    createdAt: v.createdAt,
    prompt: v.prompt,
    provenance: { origin: 'ai', authorUsername: OFFICIAL_USERNAME, model: MODEL, codeHash: hashWidgetCode(v.code) }
  }))

  // The widget's IDENTITY, minted once and committed. Version ids are re-minted on
  // every copy, so without this every seeded install would look like an unrelated
  // widget that happened to share some code — and the ten examples would have no
  // traceable ancestry at all. See app/widgets/lineage.ts.
  const lineage = {
    id: randomUUID(),
    createdAt: versions[0]!.createdAt,
    originAuthorUsername: OFFICIAL_USERNAME
  }
  // The commit record that travels with a publish: who, when, of which code hash.
  const commits = publishableHistory(
    undefined,
    versions.map((v, i) => ({
      id: v.id,
      prompt: v.prompt,
      code: v.code,
      createdAt: v.createdAt,
      provenance: entries[i]!.provenance as { origin: 'ai' }
    }))
  )

  const template: Template = {
    slug: brief.slug,
    // Named by the brief; the title-cased slug is only a fallback (and gets names
    // like "Fx Converter" wrong, which is why the field exists).
    title: brief.title ?? brief.slug.split('-').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' '),
    description: brief.description,
    category: brief.category,
    tags: brief.tags,
    connectors: brief.venues,
    scope: { versions: 'all', chat: true },
    activeVersionId: active.id,
    codeHash: hashWidgetCode(active.code),
    // `asset` is stamped by `starter:seed` when it publishes; a build has none yet.
    lineage,
    history: commits as unknown as Record<string, unknown>[],
    versions: entries
  }

  return {
    slug: brief.slug,
    template,
    chat,
    code: new Map(versions.map((v) => [v.id, v.code]))
  }
}

async function main() {
  const only = arg('--slug', '')
  const built = new Set(presentSlugs())
  const todo = BRIEFS.filter((b) => (only ? b.slug === only : true) && (force || !built.has(b.slug)))
  if (!todo.length) {
    console.log(only ? `${only} already built (use --force to rebuild)` : 'Every brief is already built.')
    return
  }

  const client = new Anthropic({ apiKey: need('NUXT_ANTHROPIC_API_KEY') })
  console.log(`Building ${todo.length} widget(s) with ${MODEL}\n`)

  const failed: string[] = []
  for (const brief of todo) {
    console.log(`  ${brief.slug}`)
    try {
      const widget = await build(brief, client)
      writeWidget(widget)
      console.log(`  ✓ ${brief.slug} → ${widget.template.versions.length} versions, ${widget.chat.length} turns, ${widgetDir(brief.slug).replace(ROOT + '/', '')}\n`)
    } catch (error) {
      failed.push(brief.slug)
      console.error(`  ✗ ${brief.slug}: ${error instanceof Error ? error.message : error}\n`)
    }
  }

  console.log('Next: `bun run starter:smoke` to run them, then `bun run starter:seed --yes` to publish.')
  if (failed.length) {
    console.error(`Failed: ${failed.join(', ')}`)
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
