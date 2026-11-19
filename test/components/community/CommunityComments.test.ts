// The inline comment thread under a post. Reading is public; writing is not, and
// the auth gate has a subtlety worth pinning: `userId` (from the JWT claims) can
// lag the live session by a beat right after sign-in, so a missing id alone must
// NOT throw up the auth modal — only a genuinely signed-out viewer does.
//
// The other load-bearing piece is the composer's key routing. The mention list
// gets first claim on Enter (it picks a suggestion); only an unconsumed plain
// Enter sends, and Shift+Enter always means newline.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CommunityComments from '~/components/community/CommunityComments.vue'
import type { CommunityComment } from '~/types/profileFeed'
import type { AddCommentOptions } from '~/utils/community/commentMedia'
import { __injectLivePayloadForTests, __resetCommunityLiveForTests } from '~/composables/community/useCommunityLive'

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
    // Was a bare `overflow-y-auto` (+ `overscroll-contain`). The thread is its own
    // scroller only BESIDE the post (lg+): under it the column is not height-bound, so
    // it was a scroll container that could not scroll but still contained overscroll,
    // which swallowed the wheel instead of scrolling the overlay.
    expect(thread.classes()).toEqual(expect.arrayContaining(['flex-1', 'min-h-0', 'lg:overflow-y-auto', 'lg:overscroll-contain']))
    expect(thread.classes()).not.toContain('overflow-y-auto')
    expect(thread.classes()).not.toContain('overscroll-contain')
    expect(composer.classes()).toContain('shrink-0')
    expect(composer.find('textarea').exists()).toBe(true)
    expect(thread.find('textarea').exists()).toBe(false)
    expect(nodes(wrapper)).toHaveLength(1)
  })

  it('stays a plain block under a post by default', async () => {
    const wrapper = await mount()
    expect(wrapper.attributes('data-layout')).toBe('inline')
    const classes = wrapper.find('[data-testid="comments-thread"]').classes()
    expect(classes).not.toContain('overflow-y-auto')
    expect(classes).not.toContain('lg:overflow-y-auto')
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

// Comments landing while the thread is open. Where the reader is comes from an
// IntersectionObserver (the end-of-thread marker, and each unread comment), which
// the test DOM does not run — this stand-in is driven by hand.
describe('CommunityComments — comments arriving live', () => {
  const POST = '11111111-1111-4111-8111-111111111111'
  const OTHER = '22222222-2222-4222-8222-222222222222'

  class FakeObserver {
    static last: FakeObserver | null = null
    observed = new Set<Element>()
    constructor(private readonly callback: (entries: Array<{ target: Element, isIntersecting: boolean }>) => void) {
      FakeObserver.last = this
    }

    observe(el: Element) { this.observed.add(el) }
    unobserve(el: Element) { this.observed.delete(el) }
    disconnect() { this.observed.clear() }
    report(target: Element, isIntersecting: boolean) { this.callback([{ target, isIntersecting }]) }
  }

  const original = (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver
  beforeEach(() => {
    FakeObserver.last = null
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = FakeObserver
    __resetCommunityLiveForTests()
  })
  afterEach(() => {
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = original
    __resetCommunityLiveForTests()
  })

  async function mountOpen(layout: 'inline' | 'rail' = 'rail') {
    store.comments = [comment({ id: 'c1' })]
    const wrapper = await mountSuspended(CommunityComments, { props: { postId: POST, layout } })
    // load() has settled: from here a comment that shows up is an arrival.
    await new Promise((resolve) => setTimeout(resolve, 0))
    return wrapper
  }
  const pill = (w: Awaited<ReturnType<typeof mountOpen>>) => w.find('[data-testid="new-comments-pill"]')
  const end = (w: Awaited<ReturnType<typeof mountOpen>>) => w.find('[data-testid="comments-end"]').element
  async function scrollAway(w: Awaited<ReturnType<typeof mountOpen>>) {
    FakeObserver.last!.report(end(w), false)
    await nextTick()
  }
  async function arrive(...extra: CommunityComment[]) {
    store.commentsRef!.value = [...store.commentsRef!.value, ...extra]
    await nextTick()
    await nextTick()
  }
  const later = (minute: number) => `2026-08-01T10:${String(minute).padStart(2, '0')}:00.000Z`

  it('counts them on a pill when the reader is not at the bottom', async () => {
    const wrapper = await mountOpen()
    expect(pill(wrapper).exists()).toBe(false)
    await scrollAway(wrapper)

    await arrive(comment({ id: 'c2', created_at: later(1) }))
    expect(pill(wrapper).text()).toBe('1 new comment')

    await arrive(comment({ id: 'c3', created_at: later(2) }))
    expect(pill(wrapper).text()).toBe('2 new comments')
  })

  it('shows no pill when the reader is at the bottom: the comment just appears', async () => {
    const wrapper = await mountOpen()
    const thread = wrapper.find('[data-testid="comments-thread"]').element as HTMLElement
    const scrollTo = vi.fn()
    thread.scrollTo = scrollTo as unknown as typeof thread.scrollTo

    await arrive(comment({ id: 'c2', created_at: later(1) }))

    expect(pill(wrapper).exists()).toBe(false)
    expect(nodes(wrapper)).toHaveLength(2)
    // The rail scrolls on its own, so it stays with the newest.
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  it('does not count the viewer\'s own comments', async () => {
    const wrapper = await mountOpen()
    await scrollAway(wrapper)

    await arrive(comment({ id: 'mine', profile_id: 'me', created_at: later(1) }))

    expect(pill(wrapper).exists()).toBe(false)
  })

  it('goes to the first unread comment on click, and clears once the bottom is reached', async () => {
    const wrapper = await mountOpen()
    await scrollAway(wrapper)
    await arrive(comment({ id: 'c2', created_at: later(1) }), comment({ id: 'c3', created_at: later(2) }))

    const first = wrapper.find('[data-comment-id="c2"]').element as HTMLElement
    const scrollIntoView = vi.fn()
    first.scrollIntoView = scrollIntoView as unknown as typeof first.scrollIntoView
    await pill(wrapper).trigger('click')
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }))

    // It came on screen: one fewer to read.
    expect(FakeObserver.last!.observed.has(first)).toBe(true)
    FakeObserver.last!.report(first, true)
    await nextTick()
    expect(pill(wrapper).text()).toBe('1 new comment')

    FakeObserver.last!.report(end(wrapper), true)
    await nextTick()
    expect(pill(wrapper).exists()).toBe(false)
  })

  it('works the same under a post (inline), where something else scrolls', async () => {
    const wrapper = await mountOpen('inline')
    await scrollAway(wrapper)

    await arrive(comment({ id: 'c2', created_at: later(1) }))

    expect(pill(wrapper).text()).toBe('1 new comment')
  })

  // The "…" bubble used to be a 💬 floating over the post (CommunityReactionBurst).
  // It now sits on the composer, and only for someone else's comment.
  it('shows the "…" bubble on the composer while someone else\'s comment comes in', async () => {
    const wrapper = await mountOpen()
    const bubble = () => wrapper.find('[data-testid="comments-composer"] [data-testid="comment-incoming"]')
    const counts = { rev: 2, like: 0, comment: 2, view: 0, install: 0, rt: 0, rc: {} }
    expect(bubble().exists()).toBe(false)

    __injectLivePayloadForTests({ v: 1, t: 'comment', p: POST, a: OTHER, at: 1, c: OTHER, n: counts })
    await nextTick()

    expect(bubble().exists()).toBe(true)
    expect(bubble().attributes('role')).toBe('status')
    expect(bubble().text()).toContain('A new comment is coming in')
    expect(wrapper.find('[data-testid="comments-thread"] [data-testid="comment-incoming"]').exists()).toBe(false)
  })
})
