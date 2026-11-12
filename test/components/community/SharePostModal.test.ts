// Community post preview for non-code widgets. Code still goes through the
// marketplace dialog; this one has to show what the post will look like and
// publish it without wiping an in-progress composer draft.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SharePostModal from '~/components/community/SharePostModal.vue'
import type { SharePostRequest } from '~/composables/marketplace/useShareHost'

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

const { stampLibraryEntryOrigin, stampWidgetRecordOrigin, bumpWidgetOriginTick } = vi.hoisted(() => ({
  stampLibraryEntryOrigin: vi.fn(async () => {}),
  stampWidgetRecordOrigin: vi.fn(async () => {}),
  bumpWidgetOriginTick: vi.fn()
}))

vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  stampLibraryEntryOrigin,
  stampWidgetRecordOrigin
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

    it('opens on the stored preview with its version number, then swaps to the fresh capture', async () => {
      let land: (value: string | null) => void = () => {}
      const wrapper = await mount({
        kind: 'other',
        title: 'Ticker',
        entry,
        thumbnail: STORED,
        thumbnailReady: new Promise((resolve) => { land = resolve }),
        versionNumber: 3
      })

      const frame = () => wrapper.find('[data-testid="publish-thumbnail"]')
      expect(frame().find('img').attributes('src')).toBe(STORED)
      expect(frame().text()).toContain('v3')

      land(FRESH)
      await vi.waitFor(() => expect(frame().find('img').attributes('src')).toBe(FRESH))
    })

    it('keeps the stored preview when the fresh capture fails', async () => {
      const wrapper = await mount({
        kind: 'other',
        title: 'Ticker',
        entry,
        thumbnail: STORED,
        thumbnailReady: Promise.resolve(null)
      })
      await new Promise((r) => setTimeout(r, 0))
      expect(wrapper.find('[data-testid="publish-thumbnail"] img').attributes('src')).toBe(STORED)
    })

    it('shows a capturing placeholder while there is no picture yet, and nothing when none comes', async () => {
      let land: (value: string | null) => void = () => {}
      const wrapper = await mount({
        kind: 'other',
        title: 'Ticker',
        entry,
        thumbnailReady: new Promise((resolve) => { land = resolve })
      })
      expect(wrapper.find('[data-testid="publish-thumbnail"]').text()).toContain('Capturing a preview')

      land(null)
      await vi.waitFor(() => expect(wrapper.find('[data-testid="publish-thumbnail"]').exists()).toBe(false))
    })

    it('posts the picture it shows', async () => {
      publishDirect.mockResolvedValueOnce({ postId: 'post-2' })
      const wrapper = await mount({
        kind: 'other',
        title: 'Ticker',
        entry,
        thumbnail: STORED,
        thumbnailReady: Promise.resolve(FRESH)
      })
      await vi.waitFor(() =>
        expect(wrapper.find('[data-testid="publish-thumbnail"] img').attributes('src')).toBe(FRESH))

      await wrapper.findAll('button').find((b) => b.text() === 'Post')!.trigger('click')
      await vi.waitFor(() => expect(publishDirect).toHaveBeenCalled())
      expect(publishDirect).toHaveBeenCalledWith(expect.objectContaining({
        artifact: expect.objectContaining({ kind: 'widget', thumbnail: FRESH })
      }))
    })
  })
})
