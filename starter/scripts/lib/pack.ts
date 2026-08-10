/**
 * The starter folder, from Node: where it lives, how it is read, how it is written.
 *
 * The READER OF RECORD is `app/onboarding/starterPack.ts` — that is what the app
 * actually parses at seed time, and `test/onboarding/starterPack.test.ts` runs the
 * committed folder through it. This module deliberately does not import it: that file
 * uses Nuxt's `~` aliases, which plain Node does not resolve, and dragging an alias
 * resolver into a 200-line script would cost more than it saves. So the shapes below
 * mirror it, and the test is what keeps the two honest.
 *
 * Everything here fails LOUDLY. Unlike the client — which skips a broken widget so a
 * user's first day is not a crash — a script that cannot read its own repo folder has
 * a bug, and saying so beats writing a half-pack.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const PACK_DIR = resolve(import.meta.dirname, '../..')
export const WIDGETS_DIR = resolve(PACK_DIR, 'widgets')
export const MANIFEST_PATH = resolve(PACK_DIR, 'manifest.json')

export interface Placement {
  slug: string
  fx: number
  fy: number
  fw: number
  fh: number
}

export interface Manifest {
  workspace?: { icon?: string }
  screens: { key: string; widgets: Placement[] }[]
}

export interface AssetStamp {
  id: string
  rootId: string
  version: number
  authorId?: string
  authorUsername: string
  originAuthorUsername?: string
  publishedAt?: string
}

export interface VersionEntry {
  id: string
  file: string
  createdAt: number
  prompt?: string
  provenance?: Record<string, unknown>
}

export interface Template {
  slug: string
  title: string
  description?: string
  category?: string
  tags?: string[]
  connectors?: string[]
  scope?: { versions: 'latest' | 'all'; chat: boolean }
  activeVersionId: string
  codeHash: string
  /** Stamped by `starter:seed` when it publishes. Absent on a fresh `starter:build`. */
  asset?: AssetStamp
  lineage?: Record<string, unknown>
  history?: Record<string, unknown>[]
  versions: VersionEntry[]
}

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
  at?: number
  versionId?: string
  authorId?: string
  authorUsername?: string
  authorAvatarUrl?: string
}

/** One widget's folder, fully loaded. */
export interface PackWidget {
  slug: string
  template: Template
  chat: ChatTurn[]
  /** Version id → code body, in template order. */
  code: Map<string, string>
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

/** JSON as it should look in a diff: two-space indent, newline-terminated. */
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

export function readManifest(): Manifest {
  return readJson<Manifest>(MANIFEST_PATH)
}

export function writeManifest(manifest: Manifest): void {
  writeJson(MANIFEST_PATH, manifest)
}

/** Every slug the manifest lists, in pack order. */
export function manifestSlugs(manifest: Manifest = readManifest()): string[] {
  return manifest.screens.flatMap((s) => s.widgets.map((w) => w.slug))
}

/** Every slug that actually has a folder. */
export function presentSlugs(): string[] {
  if (!existsSync(WIDGETS_DIR)) return []
  return readdirSync(WIDGETS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(resolve(WIDGETS_DIR, e.name, 'template.json')))
    .map((e) => e.name)
    .sort()
}

export function widgetDir(slug: string): string {
  return resolve(WIDGETS_DIR, slug)
}

export function readWidget(slug: string): PackWidget {
  const dir = widgetDir(slug)
  const template = readJson<Template>(resolve(dir, 'template.json'))
  const chatPath = resolve(dir, 'chat.json')
  const chat = existsSync(chatPath) ? readJson<ChatTurn[]>(chatPath) : []
  const code = new Map<string, string>()
  for (const version of template.versions) {
    const path = resolve(dir, version.file)
    if (!existsSync(path)) throw new Error(`${slug}: template.json names ${version.file}, which is missing`)
    code.set(version.id, readFileSync(path, 'utf8'))
  }
  return { slug, template, chat, code }
}

/**
 * Write (or rewrite) one widget's folder.
 *
 * Version bodies are rewritten wholesale — stale `vN.js` files from a previous pull
 * with more versions are removed, so the folder always describes exactly one publish
 * rather than accumulating orphans nothing references.
 */
export function writeWidget(widget: PackWidget): void {
  const dir = widgetDir(widget.slug)
  mkdirSync(dir, { recursive: true })
  for (const file of readdirSync(dir)) {
    if (file.endsWith('.js')) rmSync(resolve(dir, file))
  }
  for (const version of widget.template.versions) {
    const body = widget.code.get(version.id)
    if (body === undefined) throw new Error(`${widget.slug}: no code for version ${version.id}`)
    writeFileSync(resolve(dir, version.file), body.endsWith('\n') ? body : `${body}\n`, 'utf8')
  }
  writeJson(resolve(dir, 'template.json'), widget.template)
  writeJson(resolve(dir, 'chat.json'), widget.chat)
}

/** `v1.js`, `v2.js`, … in publish order. */
export function versionFileName(index: number): string {
  return `v${index + 1}.js`
}

/**
 * Record which published asset a template became.
 *
 * Called after a publish so the COMMITTED folder carries the stamp every seeded copy
 * inherits — without it the pack ships with no provenance and a user who improves an
 * example starts a rival lineage instead of continuing the official one. Rewrites
 * template.json alone; the code and the conversation are untouched.
 */
export function stampAsset(slug: string, asset: AssetStamp): void {
  const path = resolve(widgetDir(slug), 'template.json')
  const template = readJson<Template>(path)
  writeJson(path, { ...template, asset })
}
