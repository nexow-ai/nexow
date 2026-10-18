// A bot's commit history → a widget's. PURE: ids come from an injected minter, time
// from the rows themselves.
//
// Every bot version is a `bot.json` snapshot; every widget version is a tree. The rail
// stays COMPLETE: each bot version is re-rendered through fromBot into the tree it would
// have been, so stepping back through the converted widget's history shows the bot as it
// was at each commit (and the original text is always under docs/legacy/bot.json). A
// version whose spec no longer parses — a processor that was removed, a hand edit that
// never saved — still gets a version, with a backend that throws `legacy spec invalid`
// on its first tick: an honest rung, not a hole.
//
// Ids are re-minted (the widget's version-keyed logs must never collide with the bot's
// rows) and `parentId` is remapped through the old→new map; provenance is copied field
// for field, the content hash recomputed over the tree, `createdAt` kept. A final
// version marks the conversion itself and becomes the active one.

import type { WidgetChatMessage, WidgetVersion, WidgetVersionProvenance } from '~/widgets/db'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import { commitFields, BACKEND_ENTRY, ENTRY_PATH, MANIFEST_PATH, normalizeFiles, type WidgetFile } from '~/widgets/files'
import { stableStringify } from '~/widgets/apps/stableJson'
import type { LineageActor } from '~/widgets/lineage'
import type { BotVersion } from '~/bots/versions'
import { parseBotDoc, type BotDoc } from '~/bots/source'
import type { TokenUsage } from '~/codegen/usage'
import { LEGACY_BOT_DOC_PATH, README_PATH, botSlug, fromBot } from './fromBot'

export const CONVERTED_PROMPT = 'Converted from bot'

/** A `bot_messages` row as the migration reads it. */
export interface BotMessageRow {
  id: string
  role: string
  content: string
  created_at: string
  version_id?: string | null
  usage?: unknown
  meta?: unknown
}

export interface ConvertBotVersionsInput {
  botId: string
  versions: readonly BotVersion[]
  messages: readonly BotMessageRow[]
  /** The row's `enabled` flag, baked into every tree's README/legacy block. */
  enabled?: boolean
  author?: LineageActor
  /** Fresh version ids. Injected so the converter stays pure (crypto.randomUUID()
   *  in the runner, a counter in tests). */
  mintId: () => string
  /** The bot's CURRENT document (its row), for the final active version. Defaults to
   *  the newest parseable version. */
  current?: BotDoc
}

export interface ConvertedBotHistory {
  versions: WidgetVersion[]
  activeVersionId: string
  chat: WidgetChatMessage[]
  /** old bot version id → new widget version id. */
  idMap: Record<string, string>
}

/** A trim name from raw bot.json text when the spec is unusable but the JSON is not. */
function titleOf(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { title?: unknown }
    return typeof parsed?.title === 'string' && parsed.title.trim() ? parsed.title.trim() : 'Untitled bot'
  } catch {
    return 'Untitled bot'
  }
}

/**
 * The tree for a version whose spec does not parse: a backend that throws on its first
 * tick (so a deploy of it fails loudly), the raw text under docs/legacy/, a manifest
 * with no job (nothing to schedule) and a frontend that says so.
 */
export function invalidSpecTree(botId: string, raw: string, reason: string): WidgetFile[] {
  const manifest = {
    version: 1,
    slug: botSlug(botId),
    name: titleOf(raw).slice(0, 80),
    events: [],
    legacy: { kind: 'bot', id: botId, invalid: true }
  }
  const message = `legacy spec invalid: ${reason}`
  return normalizeFiles([
    {
      path: ENTRY_PATH,
      code: `export async function render(ctx) {
  const mount = ctx.mount;
  mount.innerHTML = '';
  const note = document.createElement('div');
  note.style.cssText = 'padding:14px;font:12px ui-sans-serif,system-ui,sans-serif;opacity:.7;';
  note.textContent = ${JSON.stringify(`This version of the bot could not be converted — ${message}. Pick a later version.`)};
  mount.appendChild(note);
}
`
    },
    { path: MANIFEST_PATH, code: `${stableStringify(manifest)}\n` },
    {
      path: BACKEND_ENTRY,
      code: `export default { jobs: { tick() { throw new Error(${JSON.stringify(message)}) } } }\n`
    },
    { path: LEGACY_BOT_DOC_PATH, code: raw.endsWith('\n') ? raw : `${raw}\n` },
    { path: README_PATH, code: `# ${manifest.name}\n\nThis bot version could not be converted: ${reason}\n\nThe original text is under \`${LEGACY_BOT_DOC_PATH}\`.\n` }
  ])
}

/** The tree one bot version renders to. */
export function treeForBotVersion(botId: string, code: string, enabled: boolean, author?: LineageActor): { files: WidgetFile[]; doc: BotDoc | null } {
  const parsed = parseBotDoc(code)
  if (!parsed.ok) return { files: invalidSpecTree(botId, code, parsed.error), doc: null }
  return { files: fromBot({ botId, doc: parsed.doc, enabled, author }).files, doc: parsed.doc }
}

function copyProvenance(p: BotVersion['provenance'], files: WidgetFile[]): WidgetVersionProvenance {
  const out: WidgetVersionProvenance = { origin: p?.origin ?? 'manual', codeHash: hashWidgetFiles(files) }
  if (p?.authorId) out.authorId = p.authorId
  if (p?.authorUsername) out.authorUsername = p.authorUsername
  if (p?.model) out.model = p.model
  if (p?.mode) out.mode = p.mode
  return out
}

function parseTime(iso: string): number {
  const t = new Date(iso).getTime()
  return Number.isFinite(t) ? t : 0
}

function isUsage(v: unknown): v is TokenUsage {
  return !!v && typeof v === 'object' && typeof (v as TokenUsage).inputTokens === 'number' && typeof (v as TokenUsage).outputTokens === 'number'
}

/**
 * Convert a bot's versions + chat into a widget's. Output versions are oldest-first
 * (the order createWidgetRecord expects), the final conversion version last and active.
 */
export function convertBotVersions(input: ConvertBotVersionsInput): ConvertedBotHistory {
  const { botId, mintId } = input
  const enabled = input.enabled ?? false
  const ordered = [...input.versions].sort((a, b) => a.createdAt - b.createdAt)
  const idMap: Record<string, string> = {}
  for (const v of ordered) idMap[v.id] = mintId()

  const versions: WidgetVersion[] = []
  let lastDoc: BotDoc | null = null
  for (const v of ordered) {
    const { files, doc } = treeForBotVersion(botId, v.code, enabled, input.author)
    if (doc) lastDoc = doc
    const parent = v.parentId ? idMap[v.parentId] : undefined
    versions.push({
      id: idMap[v.id]!,
      prompt: v.prompt,
      ...commitFields({ files }),
      createdAt: v.createdAt,
      ...(parent ? { parentId: parent } : {}),
      ...(v.usage ? { usage: v.usage } : {}),
      provenance: copyProvenance(v.provenance, files)
    })
  }

  // The conversion itself: the bot as it is NOW, on top of its history.
  const currentDoc = input.current ?? lastDoc
  const last = versions[versions.length - 1]
  const files = currentDoc
    ? fromBot({ botId, doc: currentDoc, enabled, author: input.author }).files
    : invalidSpecTree(botId, ordered[ordered.length - 1]?.code ?? '{}', 'no parseable version')
  const provenance: WidgetVersionProvenance = { origin: 'import', codeHash: hashWidgetFiles(files) }
  if (input.author?.authorId) provenance.authorId = input.author.authorId
  if (input.author?.authorUsername) provenance.authorUsername = input.author.authorUsername
  const active: WidgetVersion = {
    id: mintId(),
    prompt: CONVERTED_PROMPT,
    ...commitFields({ files }),
    createdAt: (last?.createdAt ?? 0) + 1,
    ...(last ? { parentId: last.id } : {}),
    provenance
  }
  versions.push(active)

  const chat: WidgetChatMessage[] = [...input.messages]
    .sort((a, b) => parseTime(a.created_at) - parseTime(b.created_at))
    .map((m) => {
      const meta = m.meta && typeof m.meta === 'object' ? (m.meta as Record<string, unknown>) : {}
      const versionId = m.version_id ? idMap[m.version_id] : undefined
      const at = parseTime(m.created_at)
      const out: WidgetChatMessage = {
        id: m.id,
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.content,
        at
      }
      if (versionId) {
        out.versionId = versionId
        out.builtVersion = true
        out.builtAt = at
      }
      if (isUsage(m.usage)) out.usage = m.usage
      if (meta.error === true) out.error = true
      if (meta.retryable === true) out.retryable = true
      return out
    })

  return { versions, activeVersionId: active.id, chat, idMap }
}
