// A widget's whole tree, loaded for the tree sheet: its repos (a page of them, plus always the
// chain to the original), the commits of the repos being drawn, and the git-graph layout.
//
// Starts with the chain expanded — the original, every fork between, and the repo asked
// about — so "where did this come from" is answered without a click; any other fork's lane
// is one click away. Hundreds of forks stay cheap: unexpanded repos cost one row of metadata.

import { fetchCommits, fetchTree, registryAvailable } from '~/widgets/repo/client'
import { hiddenForkCounts, layoutRepoGraph, treeContributors } from '~/widgets/repo/graph'
import type { RepoCommit, RepoTree, WidgetRepo } from '~/widgets/repo/types'

export function useRepoTree(lineageId: () => string | null | undefined) {
  const tree = shallowRef<RepoTree | null>(null)
  const commits = shallowRef<Map<string, RepoCommit[]>>(new Map())
  const loading = ref(false)
  const unavailable = ref(false)
  const expanding = ref<Set<string>>(new Set())

  // One load per tree at a time: the sheet's open watcher and a host re-render can both
  // ask in the same tick, and each would otherwise fetch the tree and its chain twice.
  let inFlight: { id: string; run: Promise<void> } | null = null
  function load(): Promise<void> {
    const id = lineageId()
    if (!id) return Promise.resolve()
    if (inFlight?.id === id) return inFlight.run
    const run = doLoad(id).finally(() => { if (inFlight?.run === run) inFlight = null })
    inFlight = { id, run }
    return run
  }

  async function doLoad(id: string): Promise<void> {
    loading.value = true
    try {
      const next = await fetchTree(id, { limit: 100 })
      unavailable.value = !next && !registryAvailable()
      tree.value = next
      commits.value = new Map()
      if (next) await Promise.all(next.chain.map((repo) => expand(repo)))
    } finally {
      loading.value = false
    }
  }

  async function expand(repoLineageId: string): Promise<void> {
    if (commits.value.has(repoLineageId) || expanding.value.has(repoLineageId)) return
    expanding.value = new Set([...expanding.value, repoLineageId])
    try {
      const list = (await fetchCommits(repoLineageId, { limit: 200 })) ?? []
      const next = new Map(commits.value)
      next.set(repoLineageId, list)
      commits.value = next
    } finally {
      const done = new Set(expanding.value)
      done.delete(repoLineageId)
      expanding.value = done
    }
  }

  function collapse(repoLineageId: string): void {
    if (tree.value?.chain.includes(repoLineageId)) return
    const next = new Map(commits.value)
    next.delete(repoLineageId)
    commits.value = next
  }

  async function loadMore(): Promise<void> {
    const current = tree.value
    const id = lineageId()
    if (!current?.more || !id) return
    const oldest = Math.min(...current.repos.map((r) => r.lastCommitAt ?? r.registeredAt ?? Date.now()))
    const page = await fetchTree(id, { limit: 100, before: oldest })
    if (!page) return
    const known = new Set(current.repos.map((r) => r.lineageId))
    tree.value = { ...current, repos: [...current.repos, ...page.repos.filter((r) => !known.has(r.lineageId))], more: page.more }
  }

  const repos = computed<WidgetRepo[]>(() => tree.value?.repos ?? [])
  const root = computed(() => repos.value.find((r) => r.lineageId === tree.value?.rootLineageId) ?? null)
  const layout = computed(() => layoutRepoGraph({
    repos: repos.value,
    rootLineageId: tree.value?.rootLineageId ?? '',
    commits: commits.value
  }))
  const hiddenForks = computed(() => hiddenForkCounts(repos.value, new Set(commits.value.keys())))
  const contributors = computed(() => treeContributors(layout.value.rows))

  return { tree, repos, root, commits, layout, hiddenForks, contributors, loading, unavailable, expanding, load, expand, collapse, loadMore }
}
