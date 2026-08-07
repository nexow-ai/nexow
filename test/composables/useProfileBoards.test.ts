// useProfileBoards: the moodboards data layer. CRUD hits the expected tables,
// widget items snapshot only the active version (with a per-board cap), pins
// dedupe, media uploads land in the owner's boards folder, deletions clean up
// storage, writes gate on auth, and pinned-post hydration merges post + author
// + media client-side.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { MAX_BOARD_WIDGETS, useProfileBoards } from '~/composables/account/useProfileBoards'
import type { ProfileBoard, ProfileBoardItem } from '~/types/boards'
import type { LibraryEntry } from '~/widgets/db'

const { authMock, openAuthMock, state } = vi.hoisted(() => ({
  authMock: {
    userId: { value: 'uid-1' as string | null },
    isAuthenticated: { value: true }
  },
  openAuthMock: vi.fn(),
  state: {
    selectByTable: {} as Record<string, unknown[]>,
    selectError: null as { message: string } | null,
    writeError: null as { message: string } | null,
    uploadError: null as { message: string } | null,
    writes: [] as Array<{ table: string, op: 'insert' | 'update' | 'delete', values?: unknown }>,
    uploads: [] as string[],
    removed: [] as string[][],
    insertSeq: 0
  }
}))

function reset() {
  authMock.userId.value = 'uid-1'
  authMock.isAuthenticated.value = true
  state.selectByTable = {}
  state.selectError = null
  state.writeError = null
  state.uploadError = null
  state.writes = []
  state.uploads = []
  state.removed = []
  state.insertSeq = 0
}

function selectChain(table: string) {
  const result = () => Promise.resolve({ data: state.selectByTable[table] ?? [], error: state.selectError })
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

function errChain() {
  const result = () => Promise.resolve({ error: state.writeError })
  const links: Record<string, unknown> = {
    eq: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({
    select: () => selectChain(table),
    insert: (values: unknown) => {
      state.writes.push({ table, op: 'insert', values })
      return {
        select: () => ({
          single: async () => state.writeError
            ? { data: null, error: state.writeError }
            : {
                data: {
                  id: `row-${++state.insertSeq}`,
                  created_at: '2026-07-01T00:00:00Z',
                  url: null,
                  storage_path: null,
                  artifact: null,
                  post_id: null,
                  span_x: 1,
                  span_y: 1,
                  ...(values as Record<string, unknown>)
                },
                error: null
              }
        })
      }
    },
    update: (values: unknown) => {
      state.writes.push({ table, op: 'update', values })
      return errChain()
    },
    delete: () => {
      state.writes.push({ table, op: 'delete' })
      return errChain()
    }
  })),
  storage: {
    from: vi.fn(() => ({
      upload: async (path: string) => {
        state.uploads.push(path)
        return { error: state.uploadError }
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path}` } }),
      remove: async (paths: string[]) => {
        state.removed.push(paths)
        return { error: null }
      }
    }))
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useAuthModal', () => () => ({ openAuth: openAuthMock }))

function boardRow(id: string, over: Partial<ProfileBoard> = {}): ProfileBoard {
  return {
    id,
    profile_id: 'uid-1',
    title: `board ${id}`,
    description: null,
    visibility: 'public',
    position: 0,
    cover_url: null,
    is_featured: false,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    ...over
  }
}

function widgetItem(id: string, boardId: string): ProfileBoardItem {
  return {
    id,
    board_id: boardId,
    profile_id: 'uid-1',
    kind: 'widget',
    url: null,
    storage_path: null,
    artifact: { kind: 'widget', title: 'w', versions: [], activeVersionId: null },
    meta: null,
    post_id: null,
    position: 0,
    span_x: 1,
    span_y: 1,
    created_at: '2026-07-01T00:00:00Z'
  }
}

function libraryEntry(): LibraryEntry {
  return {
    id: 'entry-1',
    title: 'My widget',
    versions: [
      { id: 'v1', code: 'old', prompt: 'p1', createdAt: 1 },
      { id: 'v2', code: 'active code', prompt: 'p2', createdAt: 2 }
    ],
    activeVersionId: 'v2',
    createdAt: 1,
    updatedAt: 2
  } as unknown as LibraryEntry
}

describe('useProfileBoards', () => {
  beforeEach(() => {
    reset()
    vi.clearAllMocks()
    const store = useProfileBoards()
    store.boards.value = []
    store.itemsByBoard.value = {}
  })

  it('loads own boards and creates one appended at the next position', async () => {
    state.selectByTable.profile_boards = [boardRow('a')]
    const store = useProfileBoards()
    await store.loadOwnBoards()
    expect(store.boards.value.map((b) => b.id)).toEqual(['a'])

    const { board, error } = await store.createBoard('  Inspiration  ')
    expect(error).toBeUndefined()
    expect(board?.title).toBe('Inspiration')
    const insert = state.writes.find((w) => w.op === 'insert')!
    expect(insert.table).toBe('profile_boards')
    expect(insert.values).toMatchObject({ profile_id: 'uid-1', title: 'Inspiration', position: 1 })
    expect(store.boards.value).toHaveLength(2)
  })

  it('addWidgetItem snapshots only the active version', async () => {
    const store = useProfileBoards()
    const { error } = await store.addWidgetItem('b1', libraryEntry())
    expect(error).toBeUndefined()
    const insert = state.writes.find((w) => w.table === 'profile_board_items')!
    const values = insert.values as { kind: string, artifact: { versions: Array<{ id: string }>, activeVersionId: string } }
    expect(values.kind).toBe('widget')
    expect(values.artifact.versions.map((v) => v.id)).toEqual(['v2'])
    expect(values.artifact.activeVersionId).toBe('v2')
    expect(store.itemsFor('b1')).toHaveLength(1)
  })

  it('caps live widgets per board', async () => {
    const store = useProfileBoards()
    store.itemsByBoard.value = {
      b1: Array.from({ length: MAX_BOARD_WIDGETS }, (_, i) => widgetItem(`w${i}`, 'b1'))
    }
    const { error } = await store.addWidgetItem('b1', libraryEntry())
    expect(error).toBe('widgetLimit')
    expect(state.writes).toHaveLength(0)
  })

  it('pinPost dedupes per board', async () => {
    const store = useProfileBoards()
    expect((await store.pinPost('b1', 'post-1')).error).toBeUndefined()
    expect((await store.pinPost('b1', 'post-1')).error).toBe('alreadyPinned')
    expect(state.writes.filter((w) => w.op === 'insert')).toHaveLength(1)
  })

  it('addLinkItem stores the url with its preview snapshot and dedupes per board', async () => {
    const store = useProfileBoards()
    const meta = { provider: 'tiktok', title: 'A dance', thumbnailUrl: 'https://cdn.test/t.jpg' }
    const { item, error } = await store.addLinkItem('b1', ' https://www.tiktok.com/@a/video/1 ', meta)
    expect(error).toBeUndefined()
    const insert = state.writes.find((w) => w.table === 'profile_board_items')!
    expect(insert.values).toMatchObject({
      kind: 'link',
      url: 'https://www.tiktok.com/@a/video/1',
      meta,
      position: 0
    })
    // Parsed back onto the item so the board renders it without a reload.
    expect(item?.meta?.provider).toBe('tiktok')
    expect(store.itemsFor('b1')).toHaveLength(1)

    const again = await store.addLinkItem('b1', 'https://www.tiktok.com/@a/video/1', meta)
    expect(again.error).toBe('alreadySaved')
    expect(state.writes.filter((w) => w.op === 'insert')).toHaveLength(1)
  })

  it('addLinkItem refuses anything that is not an https url', async () => {
    const store = useProfileBoards()
    expect((await store.addLinkItem('b1', 'javascript:alert(1)')).error).toBe('invalidUrl')
    expect((await store.addLinkItem('b1', 'http://insecure.test/x')).error).toBe('invalidUrl')
    expect((await store.addLinkItem('b1', '')).error).toBe('invalidUrl')
    expect(state.writes).toHaveLength(0)
  })

  it('addLinkItem loads the target board first so positions do not collide', async () => {
    // The share route saves into boards it never opened: without the load, every
    // link would land at position 0 and the dedupe check would see nothing.
    state.selectByTable.profile_board_items = [
      { ...widgetItem('i1', 'b9'), artifact: null, kind: 'link', url: 'https://youtu.be/a' }
    ]
    const store = useProfileBoards()
    const { error } = await store.addLinkItem('b9', 'https://youtu.be/b')
    expect(error).toBeUndefined()
    expect(state.writes.find((w) => w.table === 'profile_board_items')!.values).toMatchObject({ position: 1 })

    expect((await store.addLinkItem('b9', 'https://youtu.be/a')).error).toBe('alreadySaved')
  })

  it('addMediaItem uploads into the boards folder and records url + path', async () => {
    const store = useProfileBoards()
    const file = new File(['x'], 'pic.png', { type: 'image/png' })
    const { error } = await store.addMediaItem('b1', file)
    expect(error).toBeUndefined()
    expect(state.uploads).toHaveLength(1)
    expect(state.uploads[0]).toMatch(/^uid-1\/boards\/b1\//)
    const insert = state.writes.find((w) => w.table === 'profile_board_items')!
    expect(insert.values).toMatchObject({
      kind: 'image',
      storage_path: state.uploads[0],
      url: `https://cdn.test/${state.uploads[0]}`
    })

    const bad = await store.addMediaItem('b1', new File(['x'], 'notes.txt', { type: 'text/plain' }))
    expect(bad.error).toBe('unsupported')
  })

  it('removeItem deletes the row and cleans up its uploaded file', async () => {
    const store = useProfileBoards()
    const item: ProfileBoardItem = {
      ...widgetItem('i1', 'b1'),
      kind: 'image',
      artifact: null,
      storage_path: 'uid-1/boards/b1/0-1.png'
    }
    store.itemsByBoard.value = { b1: [item] }
    const { error } = await store.removeItem(item)
    expect(error).toBeUndefined()
    expect(state.writes).toEqual([{ table: 'profile_board_items', op: 'delete' }])
    expect(state.removed).toEqual([['uid-1/boards/b1/0-1.png']])
    expect(store.itemsFor('b1')).toHaveLength(0)
  })

  it('deleteBoard removes every uploaded file the board held', async () => {
    const store = useProfileBoards()
    const board = boardRow('b1')
    store.boards.value = [board]
    store.itemsByBoard.value = {
      b1: [
        { ...widgetItem('i1', 'b1'), kind: 'image', artifact: null, storage_path: 'p1' },
        { ...widgetItem('i2', 'b1'), kind: 'video', artifact: null, storage_path: 'p2' },
        widgetItem('i3', 'b1')
      ]
    }
    const { error } = await store.deleteBoard(board)
    expect(error).toBeUndefined()
    expect(state.removed).toEqual([['p1', 'p2']])
    expect(store.boards.value).toHaveLength(0)
  })

  it('setFeatured clears siblings then marks the board and forces public', async () => {
    const store = useProfileBoards()
    const a = boardRow('a', { is_featured: true })
    const b = boardRow('b', { visibility: 'private', is_featured: false })
    store.boards.value = [a, b]
    const { error } = await store.setFeatured(b, true)
    expect(error).toBeUndefined()
    expect(state.writes.filter((w) => w.op === 'update')).toEqual([
      { table: 'profile_boards', op: 'update', values: { visibility: 'public' } },
      { table: 'profile_boards', op: 'update', values: { is_featured: false } },
      { table: 'profile_boards', op: 'update', values: { is_featured: true } }
    ])
    expect(b.visibility).toBe('public')
    expect(a.is_featured).toBe(false)
    expect(b.is_featured).toBe(true)
  })

  it('gates every write on auth and opens the signup modal', async () => {
    authMock.userId.value = null
    authMock.isAuthenticated.value = false
    const store = useProfileBoards()
    expect((await store.createBoard('x')).error).toBe('notSignedIn')
    expect((await store.pinPost('b1', 'p1')).error).toBe('notSignedIn')
    expect((await store.addWidgetItem('b1', libraryEntry())).error).toBe('notSignedIn')
    expect(openAuthMock).toHaveBeenCalled()
    expect(state.writes).toHaveLength(0)
  })

  it('updateItemSpan persists span_x / span_y and patches the item', async () => {
    const store = useProfileBoards()
    const item = widgetItem('i1', 'b1')
    store.itemsByBoard.value = { b1: [item] }
    const { error } = await store.updateItemSpan(item, { x: 2, y: 1 })
    expect(error).toBeUndefined()
    expect(state.writes[0]).toMatchObject({ table: 'profile_board_items', op: 'update', values: { span_x: 2, span_y: 1 } })
    expect(item.span_x).toBe(2)
  })

  it('hydratePinnedPosts merges post + author + ordered media, skipping deleted posts', async () => {
    state.selectByTable.profile_posts = [{
      id: 'post-1',
      profile_id: 'author-1',
      body: 'hello',
      kind: 'text',
      artifact: null,
      like_count: 3,
      comment_count: 1,
      install_count: 0,
      pinned_at: null,
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-07-01T00:00:00Z'
    }]
    state.selectByTable.profiles = [{ id: 'author-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    state.selectByTable.profile_post_media = [
      { id: 'm2', post_id: 'post-1', profile_id: 'author-1', url: 'u2', storage_path: 's2', media_type: 'image', position: 1, created_at: 'x' },
      { id: 'm1', post_id: 'post-1', profile_id: 'author-1', url: 'u1', storage_path: 's1', media_type: 'image', position: 0, created_at: 'x' }
    ]
    const store = useProfileBoards()
    const items: ProfileBoardItem[] = [
      { ...widgetItem('i1', 'b1'), kind: 'post', artifact: null, post_id: 'post-1' },
      { ...widgetItem('i2', 'b1'), kind: 'post', artifact: null, post_id: 'post-gone' }
    ]
    const hydrated = await store.hydratePinnedPosts(items)
    expect(hydrated.size).toBe(1)
    const post = hydrated.get('post-1')!
    expect(post.author_username).toBe('ada')
    expect(post.media.map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(hydrated.has('post-gone')).toBe(false)
  })
})
