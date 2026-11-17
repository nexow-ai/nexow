// The inline comment thread under a post. Reading is public; writing is not, and
// the auth gate has a subtlety worth pinning: `userId` (from the JWT claims) can
// lag the live session by a beat right after sign-in, so a missing id alone must
// NOT throw up the auth modal — only a genuinely signed-out viewer does.
//
// The other load-bearing piece is the composer's key routing. The mention list
// gets first claim on Enter (it picks a suggestion); only an unconsumed plain
// Enter sends, and Shift+Enter always means newline.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CommunityComments from '~/components/community/CommunityComments.vue'
import type { CommunityComment } from '~/types/profileFeed'
import type { AddCommentOptions } from '~/utils/community/commentMedia'

const { store, notify, nexowDb } = vi.hoisted(() => ({
  notify: vi.fn(),
  // The @nexow jobs table, as useNexowReplies reads it.
  nexowDb: { rows: [] as Record<string, unknown>[], loads: 0 },
  store: {
    comments: [] as CommunityComment[],
    commentsRef: null as Ref<CommunityComment[]> | null,
    loading: false,
    loadingEarlier: false,
    hasEarlier: false,
    posting: false,
    userId: 'me',
    isAuthenticated: true,
    addError: null as string | null,
    editError: null as string | null,
    removeError: null as string | null,
    mentionsOpen: false,
    mentionHandled: false,
    load: vi.fn(async () => {}),
    loadEarlier: vi.fn(async () => {}),
    add: vi.fn<(_body: string, _parent: string | null, options?: AddCommentOptions) => Promise<{ error?: string | null; id?: string }>>(async (_body, _parent, options): Promise<{ error?: string | null; id?: string }> => ({ error: store.addError, ...(options ? { id: options.commentId } : {}) })),
    refreshMedia: vi.fn(async (_id: string) => {}),
    edit: vi.fn(async (_c: CommunityComment, _body: string) => ({ error: store.editError })),
    remove: vi.fn(async (_c: CommunityComment) => ({ error: store.removeError })),
    startRealtime: vi.fn(),
    openAuth: vi.fn(),
    applyMention: vi.fn()
  }
}))

vi.mock('~/utils/notify', () => ({ notify }))

mockNuxtImport('useAuth', () => () => ({
  userId: ref(store.userId),
  isAuthenticated: ref(store.isAuthenticated)
}))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: store.openAuth }))
mockNuxtImport('useCommunityComments', () => () => ({
  comments: (store.commentsRef = ref(store.comments)),
  loading: ref(store.loading),
  loadingEarlier: ref(store.loadingEarlier),
  hasEarlier: ref(store.hasEarlier),
  posting: ref(store.posting),
  load: store.load,
  loadEarlier: store.loadEarlier,
  add: store.add,
  refreshMedia: store.refreshMedia,
  edit: store.edit,
  remove: store.remove,
  startRealtime: store.startRealtime
}))
mockNuxtImport('useSupabaseClient', () => () => ({
  from: () => ({
    select: () => ({
      eq: () => {
        nexowDb.loads++
        return Promise.resolve({ data: nexowDb.rows, error: null })
      }
    })
  }),
  channel: () => {
    const ch: Record<string, unknown> = { on: () => ch, subscribe: () => ch }
    return ch
  },
  removeChannel: async () => 'ok'
}))
mockNuxtImport('useMentionSuggestions', () => () => ({
  suggestions: ref([]),
  open: ref(store.mentionsOpen),
  highlighted: ref(0),
  mentionedProfiles: ref([]),
  apply: store.applyMention,
  close: vi.fn(),
  handleKeydown: () => store.mentionHandled
}))

function comment(over: Partial<CommunityComment> = {}): CommunityComment {
  return {
    id: 'c1',
    post_id: 'p1',
    profile_id: 'other',
    parent_id: null,
    body: 'Nice chart',
    created_at: '2026-08-01T10:00:00.000Z',
    updated_at: null,
    author: { username: 'bob', display_name: 'Bob', avatar_url: null },
    ...over
  } as CommunityComment
}

beforeEach(() => {
  store.comments = []
  store.commentsRef = null
  nexowDb.rows = []
  nexowDb.loads = 0
  store.loading = false
  store.loadingEarlier = false
  store.hasEarlier = false
  store.posting = false
  store.userId = 'me'
  store.isAuthenticated = true
  store.addError = null
  store.editError = null
  store.removeError = null
  store.mentionsOpen = false
  store.mentionHandled = false
  vi.clearAllMocks()
})

const mount = () => mountSuspended(CommunityComments, { props: { postId: 'p1' } })
const nodes = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'CommunityCommentNode' })

/** A keydown on the composer textarea. */
async function typeKey(w: Awaited<ReturnType<typeof mount>>, key: string, opts: KeyboardEventInit = {}) {
  await w.find('textarea').trigger('keydown', { key, ...opts })
}

async function pickFiles(wrapper: Awaited<ReturnType<typeof mount>>, files: File[]) {
  const input = wrapper.get('[data-testid="comment-media-input"]')
  Object.defineProperty(input.element, 'files', { value: files, configurable: true })
  await input.trigger('change')
}

describe('CommunityComments', () => {
  it('loads the thread and joins its realtime channel on mount', async () => {
    await mount()

    expect(store.load).toHaveBeenCalled()
    expect(store.startRealtime).toHaveBeenCalled()
  })

  describe('the thread', () => {
    it('says so when there are no comments', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('No comments yet.')
      expect(nodes(wrapper)).toHaveLength(0)
    })

    // The spinner is only for the FIRST load — showing it over an already-rendered
    // thread on every realtime refetch would make the list flicker.
    it('spins only while the first load is in flight', async () => {
      store.loading = true
      const wrapper = await mount()

      expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
    })

    it('keeps showing the thread while a later load runs', async () => {
      store.loading = true
      store.comments = [comment()]
      const wrapper = await mount()

      expect(wrapper.find('[aria-busy="true"]').exists()).toBe(false)
      expect(nodes(wrapper)).toHaveLength(1)
    })

    // Only the roots are rendered here — each node renders its own children, so a
    // reply appearing at the top level too would show it twice.
    it('renders only root comments, nesting the replies into them', async () => {
      store.comments = [
        comment({ id: 'root' }),
        comment({ id: 'kid', parent_id: 'root' }),
        comment({ id: 'grandkid', parent_id: 'kid' })
      ]
      const wrapper = await mount()

      // Nodes render their own children, so three comments must produce exactly
      // three nodes — a reply listed at the top level too would render twice.
      expect(nodes(wrapper)).toHaveLength(3)
      const tree = nodes(wrapper)[0]!.props('comment') as { id: string, children: { id: string, children: unknown[] }[] }
      expect(tree.id).toBe('root')
      expect(tree.children[0]!.id).toBe('kid')
      expect(tree.children[0]!.children).toHaveLength(1)
    })

    // A reply whose parent fell outside the loaded window would otherwise vanish
    // entirely rather than appearing as its own root.
    it('promotes a reply whose parent is not loaded to a root', async () => {
      store.comments = [comment({ id: 'orphan', parent_id: 'not-loaded' })]
      const wrapper = await mount()

      expect(nodes(wrapper)).toHaveLength(1)
    })

    it('tells each node who the viewer is, so it can offer owner actions', async () => {
      store.comments = [comment()]
      const wrapper = await mount()

      expect(nodes(wrapper)[0]!.props('viewerId')).toBe('me')
    })

    it('offers to page back only when there is more', async () => {
      store.comments = [comment()]
      const wrapper = await mount()
      expect(wrapper.text()).not.toContain('Show earlier comments')

      store.hasEarlier = true
      const more = await mount()
      await more.findAll('button').find(b => b.text().includes('Show earlier'))!.trigger('click')
      expect(store.loadEarlier).toHaveBeenCalled()
    })
  })

  describe('sending', () => {
    it('sends media without text and clears the preview only after success', async () => {
      const wrapper = await mount()
      const image = new File(['photo'], 'photo.png', { type: 'image/png' })
      await pickFiles(wrapper, [image])
      expect(wrapper.find('[data-testid="composer-media"]').exists()).toBe(true)
      const button = wrapper.get('button[aria-label="Add comment"]')
      expect(button.attributes('disabled')).toBeUndefined()
      await button.trigger('click')
      await vi.waitFor(() => expect(store.add).toHaveBeenCalledWith('', null, expect.objectContaining({ files: [image], commentId: expect.any(String) })))
      await vi.waitFor(() => expect(wrapper.find('[data-testid="composer-media"]').exists()).toBe(false))
    })

    it('keeps files, words and the same comment identity after a failed send', async () => {
      store.addError = 'failed'
      const wrapper = await mount()
      const image = new File(['photo'], 'photo.png', { type: 'image/png' })
      await wrapper.get('textarea').setValue('Keep my caption')
      await pickFiles(wrapper, [image])
      await wrapper.get('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(store.add).toHaveBeenCalledTimes(1))
      const firstId = store.add.mock.calls[0]![2]!.commentId
      expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('Keep my caption')
      expect(wrapper.find('[data-testid="composer-media"]').exists()).toBe(true)
      store.addError = null
      await wrapper.get('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(store.add).toHaveBeenCalledTimes(2))
      expect(store.add.mock.calls[1]![2]!.commentId).toBe(firstId)
    })

    it('keeps the draft when an upload send returns no matching publication receipt', async () => {
      store.add.mockResolvedValueOnce({ id: 'different-comment' })
      const wrapper = await mount()
      await pickFiles(wrapper, [new File(['photo'], 'photo.png', { type: 'image/png' })])
      await wrapper.get('textarea').setValue('Keep until confirmed')
      await wrapper.get('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())
      expect(wrapper.find('[data-testid="composer-media"]').exists()).toBe(true)
      expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('Keep until confirmed')
    })

    it('preserves edited content as a new draft when an uncertain prior send already succeeded', async () => {
      store.add.mockResolvedValueOnce({ error: 'alreadySent', id: 'sent-comment' })
      const wrapper = await mount()
      await pickFiles(wrapper, [new File(['photo'], 'photo.png', { type: 'image/png' })])
      await wrapper.get('textarea').setValue('My revised caption')
      await wrapper.get('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())
      const firstId = store.add.mock.calls[0]![2]!.commentId
      expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('My revised caption')
      expect(wrapper.find('[data-testid="composer-media"]').exists()).toBe(true)
      expect(store.add).toHaveBeenCalledTimes(1)
      await wrapper.get('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(store.add).toHaveBeenCalledTimes(2))
      expect(store.add.mock.calls[1]![2]!.commentId).not.toBe(firstId)
    })

    it('removes a picked item and rejects unsupported or oversized attachments without replacing the draft', async () => {
      const wrapper = await mount()
      await pickFiles(wrapper, [new File(['photo'], 'photo.png', { type: 'image/png' })])
      await pickFiles(wrapper, [new File(['text'], 'notes.txt', { type: 'text/plain' })])
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
      expect(wrapper.findAll('[data-testid="composer-media-item"]')).toHaveLength(1)
      const large = new File(['x'], 'large.png', { type: 'image/png' })
      Object.defineProperty(large, 'size', { value: 9 * 1024 * 1024 })
      await pickFiles(wrapper, [large])
      expect(wrapper.findAll('[data-testid="composer-media-item"]')).toHaveLength(1)
      await wrapper.get('button[aria-label="Remove photo.png"]').trigger('click')
      expect(wrapper.find('[data-testid="composer-media"]').exists()).toBe(false)
      expect(store.add).not.toHaveBeenCalled()
    })

    it('keeps the reply destination when sending an image', async () => {
      store.comments = [comment({ id: 'reply-target' })]
      const wrapper = await mount()
      nodes(wrapper)[0]!.vm.$emit('reply', store.comments[0])
      await nextTick()
      const image = new File(['photo'], 'photo.png', { type: 'image/png' })
      await pickFiles(wrapper, [image])
      await wrapper.get('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(store.add).toHaveBeenCalledWith(expect.any(String), 'reply-target', expect.objectContaining({ files: [image] })))
    })

    it('offers the same emoji picker the chat uses', async () => {
      const wrapper = await mount()
      expect(wrapper.find('button[aria-label="Emoji, stickers & GIFs"]').exists()).toBe(true)
    })

    it('cannot send an empty or whitespace-only draft', async () => {
      const wrapper = await mount()
      const send = wrapper.findAllComponents({ name: 'UButton' })
        .find(b => b.props('icon') === 'i-lucide-send')!

      expect(send.props('disabled')).toBe(true)
      await wrapper.find('textarea').setValue('   ')
      expect(send.props('disabled')).toBe(true)
    })

    it('posts the draft and clears the composer', async () => {
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('Great work')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(store.add).toHaveBeenCalledWith('Great work', null))

      await vi.waitFor(() =>
        expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(''))
    })

    it('sends on Enter', async () => {
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('Great work')
      await typeKey(wrapper, 'Enter')

      await vi.waitFor(() => expect(store.add).toHaveBeenCalled())
    })

    it('Shift+Enter writes a newline instead of sending', async () => {
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('Line one')
      await typeKey(wrapper, 'Enter', { shiftKey: true })

      expect(store.add).not.toHaveBeenCalled()
    })

    // An IME's confirm keystroke arrives as Enter; sending on it truncates what
    // anyone typing Japanese or Chinese was mid-way through composing.
    it('ignores the Enter that confirms an IME composition', async () => {
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('こんにち')
      await typeKey(wrapper, 'Enter', { isComposing: true })

      expect(store.add).not.toHaveBeenCalled()
    })

    // The mention list owns Enter while it is picking; sending as well would post
    // the half-typed handle.
    it('lets the mention list have Enter first', async () => {
      store.mentionHandled = true
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('@bo')
      await typeKey(wrapper, 'Enter')

      expect(store.add).not.toHaveBeenCalled()
    })

    it('locks the composer while a post is in flight', async () => {
      store.posting = true
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'UTextarea' }).props('disabled')).toBe(true)
    })

    it('reports a failed post', async () => {
      store.addError = 'failed'
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('x')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith({ level: 'error', title: 'Could not post your comment.' }))
    })

    // "empty" is the composer's own guard reporting back; the user already sees an
    // empty box and does not need a toast about it.
    it('stays quiet when the post was rejected as empty', async () => {
      store.addError = 'empty'
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('x')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(store.add).toHaveBeenCalled())

      expect(notify).not.toHaveBeenCalled()
    })

    it('keeps the draft when the post failed', async () => {
      store.addError = 'failed'
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('worth keeping')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())

      expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('worth keeping')
    })
  })

  describe('the auth gate', () => {
    it('sends a signed-out viewer to the auth modal instead of posting', async () => {
      store.userId = ''
      store.isAuthenticated = false
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('hello')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')

      expect(store.openAuth).toHaveBeenCalledWith('email')
      expect(store.add).not.toHaveBeenCalled()
    })

    // Right after sign-in the claims can lag the live session by a beat. Throwing
    // up the auth modal at a user who IS signed in is the failure to avoid.
    it('does not prompt a signed-in viewer whose claims have not landed yet', async () => {
      store.userId = ''
      store.isAuthenticated = true
      const wrapper = await mount()
      await wrapper.find('textarea').setValue('hello')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')

      expect(store.openAuth).not.toHaveBeenCalled()
      expect(store.add).not.toHaveBeenCalled()
    })

    it('gates replying the same way', async () => {
      store.userId = ''
      store.isAuthenticated = false
      store.comments = [comment()]
      const wrapper = await mount()

      nodes(wrapper)[0]!.vm.$emit('reply', comment())
      await wrapper.vm.$nextTick()

      expect(store.openAuth).toHaveBeenCalledWith('email')
      expect(wrapper.text()).not.toContain('Replying to')
    })
  })

  describe('replying', () => {
    beforeEach(() => {
      store.comments = [comment()]
    })

    it('names who is being replied to and pre-fills their handle', async () => {
      const wrapper = await mount()
      nodes(wrapper)[0]!.vm.$emit('reply', comment())
      await wrapper.vm.$nextTick()

      expect(wrapper.text()).toContain('Replying to Bob')
      expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('@bob ')
    })

    it('falls back to the username, then to a placeholder name', async () => {
      const wrapper = await mount()

      nodes(wrapper)[0]!.vm.$emit('reply', comment({ author: { username: 'bob', display_name: null, avatar_url: null } }))
      await wrapper.vm.$nextTick()
      expect(wrapper.text()).toContain('Replying to bob')

      nodes(wrapper)[0]!.vm.$emit('reply', comment({ author: null }))
      await wrapper.vm.$nextTick()
      expect(wrapper.text()).toContain('Replying to Nexow user')
    })

    it('posts the reply against its parent', async () => {
      const wrapper = await mount()
      nodes(wrapper)[0]!.vm.$emit('reply', comment({ id: 'parent-7' }))
      await wrapper.vm.$nextTick()

      await wrapper.find('textarea').setValue('@bob agreed')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(store.add).toHaveBeenCalledWith('@bob agreed', 'parent-7'))
    })

    // A posted reply must drop the reply target, or the NEXT comment silently
    // threads under the same parent.
    it('drops the reply target once the reply lands', async () => {
      const wrapper = await mount()
      nodes(wrapper)[0]!.vm.$emit('reply', comment())
      await wrapper.vm.$nextTick()

      await wrapper.find('textarea').setValue('agreed')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).not.toContain('Replying to'))
    })

    it('keeps the reply target when the post failed', async () => {
      store.addError = 'failed'
      const wrapper = await mount()
      nodes(wrapper)[0]!.vm.$emit('reply', comment())
      await wrapper.vm.$nextTick()

      await wrapper.find('textarea').setValue('agreed')
      await wrapper.find('button[aria-label="Add comment"]').trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())

      expect(wrapper.text()).toContain('Replying to')
    })

    it('cancelling a reply clears both the target and the draft', async () => {
      const wrapper = await mount()
      nodes(wrapper)[0]!.vm.$emit('reply', comment())
      await wrapper.vm.$nextTick()

      await wrapper.find('button[aria-label="Cancel reply"]').trigger('click')

      expect(wrapper.text()).not.toContain('Replying to')
      expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('')
    })

    it('switches the composer placeholder while replying', async () => {
      const wrapper = await mount()
      expect(wrapper.findComponent({ name: 'UTextarea' }).props('placeholder'))
        .toContain('Write a comment')

      nodes(wrapper)[0]!.vm.$emit('reply', comment())
      await wrapper.vm.$nextTick()
      expect(wrapper.findComponent({ name: 'UTextarea' }).props('placeholder'))
        .toBe('Write a reply…')
    })
  })

  describe('owner actions', () => {
    beforeEach(() => {
      store.comments = [comment({ profile_id: 'me' })]
    })

    it('deletes a comment', async () => {
      const wrapper = await mount()
      const target = comment({ id: 'c9' })

      nodes(wrapper)[0]!.vm.$emit('delete', target)
      await vi.waitFor(() => expect(store.remove).toHaveBeenCalledWith(target))
      expect(notify).not.toHaveBeenCalled()
    })

    it('reports a failed delete', async () => {
      store.removeError = 'failed'
      const wrapper = await mount()

      nodes(wrapper)[0]!.vm.$emit('delete', comment())
      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith({ level: 'error', title: 'Could not post your comment.' }))
    })

    it('edits a comment', async () => {
      const wrapper = await mount()
      const target = comment({ id: 'c9' })

      nodes(wrapper)[0]!.vm.$emit('edit', target, 'reworded')
      await vi.waitFor(() => expect(store.edit).toHaveBeenCalledWith(target, 'reworded'))
    })

    // The one-hour window is enforced server-side; the client has to explain the
    // rejection rather than showing a generic failure.
    it('explains an edit rejected as expired', async () => {
      store.editError = 'expired'
      const wrapper = await mount()

      nodes(wrapper)[0]!.vm.$emit('edit', comment(), 'too late')
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith({
        level: 'error',
        title: 'Comments can only be edited within 1 hour of posting.'
      }))
    })

    it('stays quiet when an edit was rejected as empty', async () => {
      store.editError = 'empty'
      const wrapper = await mount()

      nodes(wrapper)[0]!.vm.$emit('edit', comment(), '')
      await vi.waitFor(() => expect(store.edit).toHaveBeenCalled())
      expect(notify).not.toHaveBeenCalled()
    })
  })

  describe('mentions', () => {
    it('shows the suggestion list only while it is picking', async () => {
      const wrapper = await mount()
      expect(wrapper.findComponent({ name: 'CommunityMentionSuggestions' }).exists()).toBe(false)

      store.mentionsOpen = true
      const picking = await mount()
      expect(picking.findComponent({ name: 'CommunityMentionSuggestions' }).exists()).toBe(true)
    })

    it('applies a picked suggestion', async () => {
      store.mentionsOpen = true
      const wrapper = await mount()

      wrapper.findComponent({ name: 'CommunityMentionSuggestions' }).vm.$emit('pick', { username: 'bob' })
      expect(store.applyMention).toHaveBeenCalledWith({ username: 'bob' })
    })
  })

  describe('@nexow asked by someone else', () => {
    // The jobs are only live while one is in flight, so a fresh "@nexow …" arriving
    // on the comments channel is what re-reads them.
    it('re-reads the jobs when a fresh mention arrives live, and shows "writing"', async () => {
      const wrapper = await mount()
      await new Promise((resolve) => setTimeout(resolve, 0))
      const before = nexowDb.loads

      nexowDb.rows = [{
        id: 'j1', post_id: 'p1', source_comment_id: 'c9', requester_id: 'other', status: 'queued',
        error_code: null, manual_retries: 0, reply_comment_id: null, created_at: new Date().toISOString()
      }]
      store.commentsRef!.value = [comment({ id: 'c9', body: '@nexow what is this?', created_at: new Date().toISOString() })]
      await nextTick()
      await new Promise((resolve) => setTimeout(resolve, 0))
      await nextTick()

      expect(nexowDb.loads).toBe(before + 1)
      expect(wrapper.text()).toContain('Nexow is writing')
    })

    it('leaves old mentions and comments that do not call it alone', async () => {
      await mount()
      await new Promise((resolve) => setTimeout(resolve, 0))
      const before = nexowDb.loads

      store.commentsRef!.value = [
        comment({ id: 'c1', body: '@nexow hi', created_at: '2026-08-01T10:00:00.000Z' }),
        comment({ id: 'c2', body: 'no mention here', created_at: new Date().toISOString() }),
        comment({ id: 'c3', body: '@nexowfan hello', created_at: new Date().toISOString() })
      ]
      await nextTick()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(nexowDb.loads).toBe(before)
    })
  })
})

// The post / asset modals give the thread a column of its own (CommunityPostCommentsRail):
// the thread scrolls inside it and the composer stays pinned under it.
describe('CommunityComments — rail layout', () => {
  const mountRail = () => mountSuspended(CommunityComments, { props: { postId: 'p1', layout: 'rail' } })

  it('scrolls the thread inside its column and pins the composer under it', async () => {
    store.comments = [comment()]
    const wrapper = await mountRail()

    expect(wrapper.attributes('data-layout')).toBe('rail')
    const thread = wrapper.find('[data-testid="comments-thread"]')
    const composer = wrapper.find('[data-testid="comments-composer"]')
    expect(thread.classes()).toEqual(expect.arrayContaining(['flex-1', 'min-h-0', 'overflow-y-auto']))
    expect(composer.classes()).toContain('shrink-0')
    expect(composer.find('textarea').exists()).toBe(true)
    expect(thread.find('textarea').exists()).toBe(false)
    expect(nodes(wrapper)).toHaveLength(1)
  })

  it('stays a plain block under a post by default', async () => {
    const wrapper = await mount()
    expect(wrapper.attributes('data-layout')).toBe('inline')
    expect(wrapper.find('[data-testid="comments-thread"]').classes()).not.toContain('overflow-y-auto')
  })

  it('lets the host land in the composer', async () => {
    const wrapper = await mountRail()
    const textarea = wrapper.find('textarea').element as HTMLTextAreaElement
    const focus = vi.spyOn(textarea, 'focus')

    ;(wrapper.vm as unknown as { focusComposer: () => void }).focusComposer()
    await nextTick()

    expect(focus).toHaveBeenCalled()
  })
})
