// What to push to a widget's repo — pure, so the rules are tested without a network.
//
// The rules (0193 enforces the same ones server-side; this keeps a client from even asking):
//   - only commits made IN this repo's lineage: an inherited version belongs to the repo it
//     was committed in, under its own author;
//   - only commits by the signed-in person (or unstamped ones made on this device before
//     stamping) — the registry files every push under the pusher's name;
//   - code only when the repo publishes code, prompts and turns only when it is public;
//   - nothing already pushed (the server would skip it anyway; this keeps payloads small).

import type { WidgetChatMessage, WidgetRecord } from '~/widgets/db'
import { codeHashOf, commitIdOf } from '~/widgets/commitId'
import { commitNumbers, lineageOfVersion } from '~/widgets/commit'
import { versionFiles } from '~/widgets/files'
import type { RepoVisibility } from './types'

export interface PushCommit {
  id: string
  parentId?: string
  n?: number
  createdAt: number
  origin: string
  model?: string
  codeHash: string
  fork?: boolean
  head?: boolean
  code?: string
  files?: Array<{ path: string; code: string }>
  prompt?: string
}

export interface PushTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  at?: number
  commitId?: string
}

/** Push batches: at most 50 commits and ~2 MB of code each (the server's own limits). */
export const PUSH_BATCH = 50
const PUSH_BYTES = 2_000_000

export function planRepoPush(input: {
  record: Pick<WidgetRecord, 'versions' | 'activeVersionId' | 'lineage' | 'chat'> & Partial<Pick<WidgetRecord, 'ancestry'>>
  lineageId: string
  me: string
  visibility: RepoVisibility
  pushed: ReadonlySet<string>
  /** Which versions may carry code even in a code repo. A publish that sent "the latest
   *  version only" opens the head and what comes after it — not the history before. */
  withBody?: (versionId: string) => boolean
}): { batches: PushCommit[][]; turns: PushTurn[] } {
  const { record, lineageId, me, visibility, pushed, withBody } = input
  const commits: PushCommit[] = []
  // Versions committed before stamping carry no number and no parent commit: number them
  // the way the rail does, and take the parent from the local tree, so they are not all
  // filed as parentless v0s.
  const numbers = commitNumbers({ versions: record.versions, ancestry: record.ancestry })
  const byId = new Map(record.versions.map((v) => [v.id, v]))
  for (const v of [...record.versions].sort((a, b) => a.createdAt - b.createdAt)) {
    if (lineageOfVersion(v, record.lineage) !== lineageId) continue
    const author = v.provenance?.authorId
    if (author && author !== me) continue
    const id = commitIdOf(v)
    if (pushed.has(id)) continue
    const p = v.provenance
    const files = versionFiles(v)
    const localParent = v.parentId ? byId.get(v.parentId) : undefined
    const parentId = p?.parentCommitId ?? (localParent ? commitIdOf(localParent) : undefined)
    const n = typeof p?.n === 'number' ? p.n : numbers.get(id)
    commits.push({
      id,
      ...(parentId ? { parentId } : {}),
      ...(typeof n === 'number' ? { n } : {}),
      createdAt: v.createdAt,
      origin: p?.origin ?? 'ai',
      ...(p?.model ? { model: p.model } : {}),
      codeHash: codeHashOf(v),
      ...(p?.fork ? { fork: true } : {}),
      ...(v.id === record.activeVersionId ? { head: true } : {}),
      ...(visibility !== 'metadata' && (!withBody || withBody(v.id))
        ? {
            code: v.code,
            ...(files.length > 1 ? { files } : {}),
            ...(visibility === 'public' && v.prompt ? { prompt: v.prompt.slice(0, 4000) } : {})
          }
        : {})
    })
  }

  const batches: PushCommit[][] = []
  let batch: PushCommit[] = []
  let bytes = 0
  for (const c of commits) {
    const size = (c.code?.length ?? 0) + (c.files ? JSON.stringify(c.files).length : 0)
    if (batch.length && (batch.length >= PUSH_BATCH || bytes + size > PUSH_BYTES)) {
      batches.push(batch)
      batch = []
      bytes = 0
    }
    batch.push(c)
    bytes += size
  }
  if (batch.length) batches.push(batch)

  const commitOf = new Map(record.versions.map((v) => [v.id, commitIdOf(v)]))
  const turns: PushTurn[] = visibility === 'public'
    ? (record.chat ?? []).filter((m) => isOwnTurn(m, me, record.lineage?.forkedFrom?.at) && !pushed.has(`turn:${m.id}`)).map((m) => {
        const commitId = m.commitId ?? (m.versionId ? commitOf.get(m.versionId) : undefined)
        return {
          id: m.id,
          role: m.role,
          content: m.content.slice(0, 4000),
          ...(typeof m.at === 'number' ? { at: m.at } : {}),
          ...(commitId ? { commitId } : {})
        }
      })
    : []
  return { batches, turns }
}

/**
 * A turn this person typed (or their session built) in THIS repo. Inherited turns are not:
 * ones a copy arrived with (`pub-…` from a published payload, `repo-…` from a checkout),
 * ones signed by someone else, and anything older than the fork point.
 */
function isOwnTurn(m: WidgetChatMessage, me: string, forkedAt?: number): boolean {
  if (m.pending || !m.content?.trim()) return false
  if (!/^[A-Za-z0-9_.:-]{1,96}$/.test(m.id) || /^(pub|repo)-/.test(m.id)) return false
  if (forkedAt !== undefined && (m.at ?? 0) < forkedAt) return false
  return !m.author?.id || m.author.id === me
}
