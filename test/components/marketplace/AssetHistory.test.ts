import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AssetHistory from '~/components/marketplace/AssetHistory.vue'
import type { AssetHistoryNode } from '~/marketplace/assetTypes'

// The lineage view is where the marketplace's promise is visible: an author's own
// follow-up continues their line, somebody else's remake BRANCHES off it and says
// whose work it came from, and a retracted version still occupies its place in the
// chain rather than vanishing and orphaning what descends from it.
//
// The modal teleports its body to document.body, so assertions read from there.
const historySpy = vi.fn<(id: string) => Promise<AssetHistoryNode[]>>()
mockNuxtImport('useMarketplaceAssets', () => () => ({ history: historySpy }))

function node(partial: Partial<AssetHistoryNode> & { assetId: string; version: number }): AssetHistoryNode {
  return {
    parentId: null,
    rootId: 'a1',
    kind: 'screen',
    title: 'BTC desk',
    authorId: 'u1',
    authorUsername: 'alice',
    authorDisplayName: null,
    authorAvatarUrl: null,
    installCount: 0,
    unlisted: false,
    publishedAt: new Date().toISOString(),
    ...partial
  } as AssetHistoryNode
}

const LINEAGE = [
  node({ assetId: 'a1', version: 1 }),
  // Alice's own second version — same line, not a remake.
  node({ assetId: 'a2', version: 2, parentId: 'a1' }),
  // Bob's remake of the original — a branch, credited to Alice.
  node({
    assetId: 'a3',
    version: 2,
    parentId: 'a1',
    authorId: 'u2',
    authorUsername: 'bob',
    title: 'BTC desk (remix)',
    installCount: 12
  })
]

/** Mount, then let the history promise resolve and the list render. */
async function open(props: Record<string, unknown>) {
  const wrapper = await mountSuspended(AssetHistory, { props: { open: true, kind: 'screen' as const, assetId: null, ...props } })
  await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

const rows = () => [...document.body.querySelectorAll('li')]

beforeEach(() => {
  historySpy.mockReset()
  historySpy.mockResolvedValue(LINEAGE)
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('MarketplaceAssetHistory', () => {
  it('loads the lineage when opened and lists every version with its author', async () => {
    await open({ assetId: 'a3' })

    expect(historySpy).toHaveBeenCalledWith('a3')
    const text = document.body.textContent ?? ''
    expect(text).toContain('alice')
    expect(text).toContain('bob')
    expect(text).toContain('v1')
    expect(text).toContain('v2')
  })

  it('marks the root as the original and only a DIFFERENT author as a remake', async () => {
    await open({ assetId: 'a3' })

    const list = rows()
    expect(list).toHaveLength(3)
    expect(list[0]!.textContent).toContain('Original')
    // Alice's own v2 continues her line — it must NOT read as a remake.
    expect(list[1]!.textContent).not.toContain('Remake')
    // Bob's branch names the version and author it forked from.
    expect(list[2]!.textContent).toContain('Remake')
    expect(list[2]!.textContent).toContain('alice')
  })

  it('highlights the version the viewer opened it from', async () => {
    await open({ assetId: 'a3', currentAssetId: 'a3' })

    const list = rows()
    expect(list[2]!.textContent).toContain('This one')
    expect(list[0]!.textContent).not.toContain('This one')
  })

  it('keeps a retracted version in the chain', async () => {
    historySpy.mockResolvedValue([
      LINEAGE[0]!,
      node({ assetId: 'a2', version: 2, parentId: 'a1', unlisted: true })
    ])
    await open({ assetId: 'a1' })

    expect(rows()).toHaveLength(2)
    expect(document.body.textContent).toContain('Unlisted')
  })

  it('does not query while closed', async () => {
    await mountSuspended(AssetHistory, { props: { open: false, assetId: 'a1', kind: 'screen' } })
    expect(historySpy).not.toHaveBeenCalled()
  })
})
