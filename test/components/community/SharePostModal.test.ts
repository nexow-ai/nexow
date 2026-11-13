// The community door: a free post to the feed. It has to show what the post will
// look like and publish it without wiping an in-progress composer draft — and, for
// a widget, file it under a category the author SAW and confirmed (the model's pick
// preselected), written back to the widget so the next publish starts from it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SharePostModal from '~/components/community/SharePostModal.vue'
import type { SharePostRequest } from '~/composables/marketplace/useShareHost'
import { versionPicture } from '~/marketplace/versionPicture'

const { notify, publishDirect, fetchMock } = vi.hoisted(() => ({
  notify: vi.fn(),
  publishDirect: vi.fn(async (_input: {
    body: string
    files?: File[]
    artifact?: unknown
    link?: unknown
  }) => ({}) as { error?: string; postId?: string }),
  fetchMock: vi.fn(async () => ({
    provider: 'web',
    title: 'Example Domain',
    description: 'An example'
  }))
}))

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))

vi.stubGlobal('$fetch', fetchMock)

const { stampLibraryEntryOrigin, stampWidgetRecordOrigin, bumpWidgetOriginTick, setLibraryEntryCategory } = vi.hoisted(() => ({
  stampLibraryEntryOrigin: vi.fn(async () => {}),
  stampWidgetRecordOrigin: vi.fn(async () => {}),
  bumpWidgetOriginTick: vi.fn(),
  setLibraryEntryCategory: vi.fn(async () => {})
}))

vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  stampLibraryEntryOrigin,
  stampWidgetRecordOrigin,
  setLibraryEntryCategory
}))

const { generateMeta, ensureWidgetMeta, setAuthorCategory } = vi.hoisted(() => ({
  generateMeta: vi.fn(async () => ({ description: 'Generated', category: 'news', tags: ['rss'] })),
  ensureWidgetMeta: vi.fn(async () => null as null | { description: string, category: string, tags: string[] }),
  setAuthorCategory: vi.fn(async () => {})
}))

vi.mock('~/composables/widgets/useWidgetMeta', () => ({
  generateMeta,
  needsDiscoveryMeta: (meta?: { description?: string, tags?: string[] }) => !(meta?.description?.trim() || meta?.tags?.length),
  useWidgetMeta: () => ({ ensureWidgetMeta, setAuthorCategory })
}))

vi.mock('~/composables/widgets/useWidgetOriginTick', () => ({
  useWidgetOriginTick: () => ref(0),
  bumpWidgetOriginTick
}))

mockNuxtImport('useAuth', () => () => ({
  profile: ref({ display_name: 'Ada', username: 'ada', avatar_url: null }),
  userId: ref('user-1')
}))

const posting = ref(false)
const visibility = ref<'public' | 'followers' | 'private'>('public')

mockNuxtImport('useCommunityCompose', () => () => ({
  publishDirect,
  posting,
  visibility
}))

const stubs = {
  UiModal: {
    props: ['open', 'title'],
    template: '<div v-if="open" class="dialog"><h2>{{ title }}</h2><slot name="body" /><slot name="footer" /></div>'
  },
  CommunityPostLinkCard: {
    props: ['artifact'],
    template: '<div class="link-card">{{ artifact.title }} {{ artifact.url }}</div>'
  }
}

function mount(request: SharePostRequest, open = true) {
  return mountSuspended(SharePostModal, {
    props: { open, request },
    global: { stubs }
  })
}

beforeEach(() => {
  posting.value = false
  visibility.value = 'public'
  publishDirect.mockResolvedValue({})
  fetchMock.mockResolvedValue({
    provider: 'web',
    title: 'Example Domain',
    description: 'An example'
  })
  vi.stubGlobal('$fetch', fetchMock)
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    blob: async () => new Blob(['png'], { type: 'image/png' })
  })))
  vi.clearAllMocks()
})

describe('CommunitySharePostModal', () => {
  it('shows a website as a link-card preview', async () => {
    const wrapper = await mount({
      kind: 'website',
      title: 'example.com',
      url: 'https://example.com/'
    })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())

    expect(wrapper.text()).toContain('Share to community')
    expect(wrapper.text()).toContain('Post preview')
    expect(wrapper.text()).toContain('Example Domain')
    expect(wrapper.text()).toContain('https://example.com/')
  })

  it('keeps Post disabled until the website preview settles', async () => {
    let resolvePreview: (value: { provider: string; title: string; description: string }) => void = () => {}
    fetchMock.mockReturnValue(new Promise((resolve) => {
      resolvePreview = resolve
    }))
    const wrapper = await mount({
      kind: 'website',
      title: 'example.com',
      url: 'https://example.com/'
    })

    const postBtn = wrapper.findAll('button').find((b) => b.text() === 'Post')!
    expect(postBtn.attributes('disabled')).toBeDefined()
    await postBtn.trigger('click')
    expect(publishDirect).not.toHaveBeenCalled()

    resolvePreview({ provider: 'web', title: 'Example Domain', description: 'An example' })
    await vi.waitFor(() => expect(postBtn.attributes('disabled')).toBeUndefined())
  })

  it('posts a website with the resolved link, without touching the composer draft', async () => {
    const wrapper = await mount({
      kind: 'website',
      title: 'example.com',
      url: 'https://example.com/'
    })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())

    await wrapper.findAll('button').find((b) => b.text() === 'Post')!.trigger('click')
    await vi.waitFor(() => expect(publishDirect).toHaveBeenCalled())

    expect(publishDirect).toHaveBeenCalledWith(expect.objectContaining({
      body: 'https://example.com/',
      files: [],
      artifact: null,
      link: expect.objectContaining({ kind: 'link', url: 'https://example.com/' })
    }))
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }))
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
  })

  it('shows the image itself as the preview', async () => {
    const wrapper = await mount({
      kind: 'image',
      title: 'Mood board',
      imageUrl: 'https://cdn.example/mood.png'
    })

    const img = wrapper.find('img')
    expect(img.attributes('src')).toBe('https://cdn.example/mood.png')
    expect(img.attributes('alt')).toBe('Mood board')
  })

  it('posts a photo as media when the image can be fetched', async () => {
    const wrapper = await mount({
      kind: 'image',
      title: 'Mood board',
      imageUrl: 'https://cdn.example/mood.png'
    })

    await wrapper.findAll('button').find((b) => b.text() === 'Post')!.trigger('click')
    await vi.waitFor(() => expect(publishDirect).toHaveBeenCalled())

    expect(publishDirect.mock.calls.length).toBeGreaterThan(0)
    const input = publishDirect.mock.calls[0]![0] as { files: File[]; link: unknown; body: string }
    expect(input.files).toHaveLength(1)
    expect(input.files[0]!.name).toMatch(/mood-board/)
    expect(input.link).toBeNull()
  })

  it('falls back to posting the image URL as a link when fetch is blocked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('cors') }))
    const wrapper = await mount({
      kind: 'image',
      title: 'Mood board',
      imageUrl: 'https://cdn.example/mood.png'
    })

    await wrapper.findAll('button').find((b) => b.text() === 'Post')!.trigger('click')
    await vi.waitFor(() => expect(publishDirect).toHaveBeenCalled())

    expect(publishDirect).toHaveBeenCalledWith(expect.objectContaining({
      body: 'https://cdn.example/mood.png',
      files: [],
      link: expect.objectContaining({
        kind: 'link',
        url: 'https://cdn.example/mood.png',
        provider: 'web'
      })
    }))
  })

  it('stamps the library entry and live widget with the new post id', async () => {
    publishDirect.mockResolvedValueOnce({ postId: 'post-1' })
    const entry = {
      id: 'lib-1',
      title: 'Cam',
      versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
      activeVersionId: 'v1',
      createdAt: 1,
      updatedAt: 1
    }
    const wrapper = await mount({
      kind: 'other',
      title: 'Cam',
      entry: entry as SharePostRequest['entry'],
      widgetId: 'w-live'
    })

    await wrapper.findAll('button').find((b) => b.text() === 'Post')!.trigger('click')
    await vi.waitFor(() => expect(stampWidgetRecordOrigin).toHaveBeenCalled())

    expect(stampLibraryEntryOrigin).toHaveBeenCalledWith(
      'lib-1',
      expect.objectContaining({ postId: 'post-1', authorId: 'user-1', authorUsername: 'ada' })
    )
    expect(stampWidgetRecordOrigin).toHaveBeenCalledWith(
      'w-live',
      expect.objectContaining({ postId: 'post-1' })
    )
    expect(bumpWidgetOriginTick).toHaveBeenCalled()
  })

  describe('the category a posted widget is filed under', () => {
    const base = {
      title: 'Ticker',
      versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
      activeVersionId: 'v1',
      createdAt: 1,
      updatedAt: 1
    }
    const radio = (wrapper: Awaited<ReturnType<typeof mount>>, label: string) =>
      wrapper.findAll('[role="radio"]').find((r) => r.text().includes(label))!

    it('preselects the widget\'s own category as the suggestion and ships the author\'s pick', async () => {
      publishDirect.mockResolvedValueOnce({ postId: 'post-9' })
      const entry = { ...base, id: 'lib-9', meta: { description: 'Prices', category: 'markets', tags: ['btc'] } }
      const wrapper = await mount({ kind: 'other', title: 'Ticker', entry: entry as SharePostRequest['entry'], widgetId: 'w-9' })

      await vi.waitFor(() => expect(radio(wrapper, 'Markets').attributes('aria-checked')).toBe('true'))
      expect(radio(wrapper, 'Markets').find('[aria-label="Suggested"]').exists()).toBe(true)
      expect(generateMeta).not.toHaveBeenCalled()

      await radio(wrapper, 'Fun').trigger('click')
      await wrapper.findAll('button').find((b) => b.text() === 'Post')!.trigger('click')

      await vi.waitFor(() => expect(setAuthorCategory).toHaveBeenCalled())
      expect(publishDirect).toHaveBeenCalledWith(expect.objectContaining({
        artifact: expect.objectContaining({ kind: 'widget', category: 'fun', description: 'Prices' })
      }))
      // Written back: the next publish of this widget starts from the author's choice.
      expect(setLibraryEntryCategory).toHaveBeenCalledWith('lib-9', 'fun')
      expect(setAuthorCategory).toHaveBeenCalledWith('w-9', 'fun')
    })

    it('asks the model for a suggestion when the widget has no details yet', async () => {
      const entry = { ...base, id: 'lib-10' }
      const wrapper = await mount({ kind: 'other', title: 'Ticker', entry: entry as SharePostRequest['entry'] })

      await vi.waitFor(() => expect(radio(wrapper, 'News').attributes('aria-checked')).toBe('true'))
      expect(generateMeta).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ticker', code: expect.stringContaining('render') }))
    })

    it('keeps a category the author already chose, without suggesting one', async () => {
      const entry = { ...base, id: 'lib-11', meta: { description: 'x', category: 'trading', tags: [], categoryByAuthor: true } }
      const wrapper = await mount({ kind: 'other', title: 'Ticker', entry: entry as SharePostRequest['entry'] })

      await vi.waitFor(() => expect(radio(wrapper, 'Trading').attributes('aria-checked')).toBe('true'))
      expect(wrapper.find('[aria-label="Suggested"]').exists()).toBe(false)
    })
  })

  describe('the picture of the version being posted', () => {
    const entry = {
      id: 'lib-2',
      title: 'Ticker',
      versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
      activeVersionId: 'v1',
      createdAt: 1,
      updatedAt: 1
    } as SharePostRequest['entry']
    const STORED = 'data:image/jpeg;base64,c3RvcmVk'
    const FRESH = 'data:image/jpeg;base64,ZnJlc2g='

    function deferred() {
      let resolve!: (value: string | null) => void
      const promise = new Promise<string | null>((r) => { resolve = r })
      return { promise, resolve }
    }

    const frame = (wrapper: Awaited<ReturnType<typeof mount>>) =>
      wrapper.find('[data-testid="publish-thumbnail"]')

    it('opens on the stored preview with its version number, then swaps to the fresh capture', async () => {
      const shot = deferred()
      const wrapper = await mount({
        kind: 'other',
        title: 'Ticker',
        entry,
        picture: versionPicture({ stored: STORED, capture: () => shot.promise, autoCapture: 'always', version: 3 })
      })

      expect(frame(wrapper).find('img').attributes('src')).toBe(STORED)
      expect(frame(wrapper).text()).toContain('v3')
      // Retake is hidden while a picture is still being taken.
      expect(wrapper.find('[data-testid="publish-thumbnail-retake"]').exists()).toBe(false)

      shot.resolve(FRESH)
      await vi.waitFor(() => expect(frame(wrapper).find('img').attributes('src')).toBe(FRESH))
    })

    it('says a preview is coming, then offers Retake when none came', async () => {
      const shot = deferred()
      const wrapper = await mount({
        kind: 'other',
        title: 'Ticker',
        entry,
        picture: versionPicture({ capture: () => shot.promise, autoCapture: 'always' })
      })
      expect(frame(wrapper).text()).toContain('Preparing a preview')

      shot.resolve(null)
      await vi.waitFor(() => expect(frame(wrapper).text()).toContain('No preview yet'))
      expect(wrapper.find('[data-testid="publish-thumbnail-retake"]').exists()).toBe(true)
    })

    it('takes a new picture on Retake and shows it', async () => {
      const capture = vi.fn(async () => FRESH)
      const wrapper = await mount({
        kind: 'other',
        title: 'Ticker',
        entry,
        picture: versionPicture({ stored: STORED, capture })
      })
      expect(capture).not.toHaveBeenCalled()

      await wrapper.find('[data-testid="publish-thumbnail-retake"]').trigger('click')
      expect(capture).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(frame(wrapper).find('img').attributes('src')).toBe(FRESH))
    })

    it('shows no frame when there is no picture and no way to take one', async () => {
      const wrapper = await mount({ kind: 'other', title: 'Ticker', entry, picture: versionPicture({}) })
      expect(frame(wrapper).exists()).toBe(false)
    })

    it('waits for a capture still running, then posts that picture', async () => {
      publishDirect.mockResolvedValueOnce({ postId: 'post-2' })
      const shot = deferred()
      const wrapper = await mount({
        kind: 'other',
        title: 'Ticker',
        entry,
        picture: versionPicture({ stored: STORED, capture: () => shot.promise, autoCapture: 'always' })
      })

      await wrapper.findAll('button').find((b) => b.text() === 'Post')!.trigger('click')
      await new Promise((r) => setTimeout(r, 0))
      expect(publishDirect).not.toHaveBeenCalled()

      shot.resolve(FRESH)
      await vi.waitFor(() => expect(publishDirect).toHaveBeenCalled())
      expect(publishDirect).toHaveBeenCalledWith(expect.objectContaining({
        artifact: expect.objectContaining({ kind: 'widget', thumbnail: FRESH })
      }))
    })
  })
})
