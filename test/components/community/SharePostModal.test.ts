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
  publishDirect: vi.fn(async () => ({}) as { error?: string }),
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

mockNuxtImport('useAuth', () => () => ({
  profile: ref({ display_name: 'Ada', username: 'ada', avatar_url: null })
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
})
