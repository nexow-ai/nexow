// The widget registry as the client reads it (migration 0193). Shapes mirror the JSON the
// widget_repo_* functions return; everything arriving here is network data and is parsed
// (./parse) before it is believed.

/**
 * How much of a repo anyone but its owner can read:
 *   metadata — that it exists, its commits' who/when/number/edges, their pictures;
 *   source   — plus every commit's code;
 *   public   — plus the prompts and the conversation.
 */
export type RepoVisibility = 'metadata' | 'source' | 'public'

export interface WidgetRepo {
  lineageId: string
  rootLineageId: string
  forkedFromLineageId?: string
  forkedFromCommitId?: string
  forkVerified?: boolean
  ownerId?: string
  ownerUsername?: string
  ownerAvatarUrl?: string
  title: string
  icon?: { url: string; kind?: string }
  visibility: RepoVisibility
  sync: boolean
  hidden?: boolean
  headCommitId?: string
  commitCount: number
  forkCount: number
  cloneCount: number
  releaseAssetId?: string
  originAt?: number
  registeredAt?: number
  lastCommitAt?: number
}

export interface RepoCommit {
  id: string
  lineageId: string
  parentLineageId?: string
  parentId?: string
  n: number
  authorId?: string
  authorUsername?: string
  /** The author was claimed by someone else's release, not proven by who pushed it. */
  authorAsserted?: boolean
  origin: 'ai' | 'manual' | 'import' | 'amend'
  model?: string
  codeHash?: string
  fork?: boolean
  createdAt: number
  /** Its author uploaded a picture of it (~/widgets/versionThumbs). */
  thumb?: boolean
  /** The registry holds its code (whether THIS reader may read it is checkout's call). */
  hasBody?: boolean
}

export interface RepoTree {
  rootLineageId: string
  /** Repo ids from the root down to the one asked about — always complete. */
  chain: string[]
  repos: WidgetRepo[]
  more: boolean
}

export interface RepoBody {
  lineageId: string
  code: string
  files?: Array<{ path: string; code: string }>
  prompt?: string
}

export interface RepoChatTurn {
  id: string
  lineageId: string
  role: 'user' | 'assistant'
  content: string
  at: number
  commitId?: string
  authorId?: string
  authorUsername?: string
  authorAvatarUrl?: string
}

export interface RepoCheckout {
  repo: WidgetRepo
  commit: RepoCommit
  /** Root first, the checked-out commit last. */
  path: RepoCommit[]
  /** Code for the nearest readable commits on the path, by commit id. */
  bodies: Record<string, RepoBody>
  chat: RepoChatTurn[]
}

/**
 * What a local widget record knows about its place in the registry (head-only, per copy).
 *
 *   lineageId  — set when THIS account owns a registered repo for the widget's lineage
 *                (it published it, or its fork was registered);
 *   upstream   — set when the copy came from a registered repo someone else owns, so its
 *                first change can be filed as a fork of it.
 */
export interface WidgetRepoLink {
  lineageId?: string
  visibility?: RepoVisibility
  sync?: boolean
  upstream?: { lineageId: string; visibility: RepoVisibility }
}
