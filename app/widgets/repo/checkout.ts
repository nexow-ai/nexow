// A registry checkout, turned into what a local widget record is made of. Pure.
//
// The path runs from the widget's first version to the commit being installed, across every
// fork point on the way. Commits whose code came back become runnable versions (with their
// commit ids, so the copy agrees with every other copy about what each one is); the rest stay
// as ancestry — attributable, numbered, fetchable on demand. The conversation along the path
// comes with it, each build turn linked to its commit. The copy is the SAME widget as the repo
// it came from (its lineage), so its first change forks that repo, from the version changed.

import type { WidgetChatMessage, WidgetVersion } from '~/widgets/db'
import type { PublicCommit } from '~/widgets/history'
import type { WidgetLineage } from '~/widgets/lineage'
import type { RepoBody, RepoCheckout, RepoCommit, RepoVisibility } from './types'

export interface MaterializedCheckout {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  ancestry: PublicCommit[]
  chat: WidgetChatMessage[]
  lineage: WidgetLineage
  upstream: { lineageId: string; visibility: RepoVisibility }
}

/** A local version for a commit whose code came back. Its id is temporary: every copy
 *  path re-mints ids (and rebuilds parent edges from the commit ids kept here). */
export function versionFromCommit(commit: RepoCommit, body: RepoBody): WidgetVersion {
  return {
    id: `repo-${commit.id}`,
    prompt: body.prompt ?? '',
    code: body.code,
    ...(body.files && body.files.length > 1 ? { files: body.files } : {}),
    createdAt: commit.createdAt,
    ...(commit.parentId ? { parentId: `repo-${commit.parentId}` } : {}),
    provenance: {
      origin: commit.origin,
      commitId: commit.id,
      lineageId: commit.lineageId,
      n: commit.n,
      ...(commit.parentId ? { parentCommitId: commit.parentId } : {}),
      ...(commit.codeHash ? { codeHash: commit.codeHash } : {}),
      ...(commit.authorId ? { authorId: commit.authorId } : {}),
      ...(commit.authorUsername ? { authorUsername: commit.authorUsername } : {}),
      ...(commit.model ? { model: commit.model } : {}),
      ...(commit.fork ? { fork: true } : {})
    }
  }
}

/** The metadata-only form of a commit, for the ancestry a copy carries. */
export function publicCommitFrom(commit: RepoCommit): PublicCommit {
  return {
    id: commit.id,
    createdAt: commit.createdAt,
    origin: commit.origin,
    n: commit.n,
    lineageId: commit.lineageId,
    ...(commit.parentId ? { parentId: commit.parentId } : {}),
    ...(commit.codeHash ? { codeHash: commit.codeHash } : {}),
    ...(commit.authorId ? { authorId: commit.authorId } : {}),
    ...(commit.authorUsername ? { authorUsername: commit.authorUsername } : {}),
    ...(commit.model ? { model: commit.model } : {}),
    ...(commit.fork ? { fork: true } : {}),
    ...(commit.thumb ? { thumb: true } : {})
  }
}

export function materializeCheckout(result: RepoCheckout): MaterializedCheckout | null {
  const path = result.path.length ? result.path : [result.commit]
  const versions: WidgetVersion[] = []
  const ancestry: PublicCommit[] = []
  for (const commit of path) {
    const body = result.bodies[commit.id]
    if (body) versions.push(versionFromCommit(commit, body))
    else ancestry.push(publicCommitFrom(commit))
  }
  // Nothing runnable came back (a metadata repo, a paywall): there is nothing to install.
  const head = versions.find((v) => v.provenance?.commitId === result.commit.id)
  if (!head) return null
  // A parent edge into a commit that stayed ancestry is dropped here and rebuilt from the
  // commit id by the copy path; one into a materialized sibling stays.
  const held = new Set(versions.map((v) => v.id))
  for (const v of versions) if (v.parentId && !held.has(v.parentId)) delete v.parentId

  const root = path[0]!
  const repo = result.repo
  const forkPoint = repo.forkedFromCommitId ? path.find((c) => c.id === repo.forkedFromCommitId) : undefined
  const lineage: WidgetLineage = {
    id: repo.lineageId,
    createdAt: repo.originAt ?? root.createdAt,
    ...(root.authorId ? { originAuthorId: root.authorId } : {}),
    ...(root.authorUsername ? { originAuthorUsername: root.authorUsername } : {}),
    ...(repo.forkedFromLineageId
      ? {
          forkedFrom: {
            lineageId: repo.forkedFromLineageId,
            atVersion: forkPoint?.n ?? 0,
            at: repo.registeredAt ?? result.commit.createdAt,
            ...(repo.forkedFromCommitId ? { atCommitId: repo.forkedFromCommitId } : {}),
            ...(forkPoint?.codeHash ? { atCodeHash: forkPoint.codeHash } : {}),
            ...(repo.ownerId ? { authorId: repo.ownerId } : {}),
            ...(repo.ownerUsername ? { authorUsername: repo.ownerUsername } : {})
          }
        }
      : {})
  }

  const chat: WidgetChatMessage[] = result.chat.map((turn) => ({
    // `repo-` marks a turn this copy ARRIVED with — never pushed as the installer's own.
    id: `repo-${turn.id}`.slice(0, 96),
    role: turn.role,
    content: turn.content,
    at: turn.at,
    ...(turn.commitId ? { commitId: turn.commitId, builtVersion: true, versionId: `repo-${turn.commitId}` } : {}),
    ...(turn.authorId || turn.authorUsername
      ? {
          author: {
            ...(turn.authorId ? { id: turn.authorId } : {}),
            ...(turn.authorUsername ? { username: turn.authorUsername } : {}),
            ...(turn.authorAvatarUrl ? { avatarUrl: turn.authorAvatarUrl } : {})
          }
        }
      : {})
  }))

  return {
    title: repo.title || 'Widget',
    versions,
    activeVersionId: head.id,
    ancestry,
    chat,
    lineage,
    upstream: { lineageId: repo.lineageId, visibility: repo.visibility }
  }
}
