import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import ProfileContentGrid from '~/components/account/ProfileContentGrid.vue'
import { useProfileContent } from '~/composables/account/useProfileContent'

const { rpc, auth, visible, media } = vi.hoisted(() => ({ rpc: vi.fn(), auth: { userId: { value: 'viewer' as string | null } }, visible: { value: true }, media: [
  { id: 'one', url: 'https://example.test/one.jpg', media_type: 'image', position: 0 },
  { id: 'clip', url: 'https://example.test/clip.mp4', media_type: 'video', position: 1 },
  { id: 'two', url: 'https://example.test/two.jpg', media_type: 'image', position: 2 }
] }))
const row = (id: string) => ({ id, profile_id: 'author', kind: 'text', body: 'Mixed carousel', created_at: '2026-11-15T12:00:00Z', media, artifact: null })
auth.userId = ref('viewer')
const chain = (table: string) => {
  const c = { eq: () => c, in: () => c, order: () => c, limit: () => c, maybeSingle: async () => ({ data: visible.value ? { id: 'post' } : null, error: null }), then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: table === 'profile_post_media' ? media : [{ id: 'post' }], error: null }).then(resolve) }
  return c
}
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useSupabaseClient', () => () => ({ rpc, from: (table: string) => ({ select: () => chain(table) }) }))
const viewer = defineComponent({ props: ['media', 'modelValue', 'showPost'], emits: ['showPost', 'close'], setup: (p, { emit }) => () => h('div', { 'data-viewer-index': p.modelValue }, [h('button', { onClick: () => emit('showPost') }, 'View post')]) })
const postModal = defineComponent({ props: ['postId'], setup: p => () => h('div', { 'data-open-post': p.postId }) })
beforeEach(() => {
  useState('profile-content-pages').value = {}
  visible.value = true
  auth.userId.value = 'viewer'
  rpc.mockReset(); rpc.mockImplementation(async () => ({ data: { posts: visible.value ? [row('post')] : [], next: null }, error: null }))
})
describe('profile media collections', () => {
  it('filters on the server, includes all carousel photos, and opens the selected medium with post context', async () => {
    const wrapper = await mountSuspended(ProfileContentGrid, { props: { profileId: 'author', kind: 'photos' }, global: { stubs: { CommunityMediaLightbox: viewer, CommunityPostModal: postModal } } })
    await flushPromises()
    expect(rpc).toHaveBeenCalledWith('profile_content_page', expect.objectContaining({ p_profile: 'author', p_kind: 'photos', p_limit: 24 }))
    const tiles = wrapper.findAll('button.group')
    expect(tiles).toHaveLength(2)
    expect(wrapper.findAll('img').every(image => image.attributes('loading') === 'lazy')).toBe(true)
    expect(wrapper.findAll('iframe')).toHaveLength(0)
    await tiles[1]!.trigger('click'); await flushPromises()
    expect(wrapper.find('[data-viewer-index]').attributes('data-viewer-index')).toBe('2')
    await wrapper.find('[data-viewer-index] button').trigger('click'); await nextTick()
    expect(wrapper.find('[data-open-post]').attributes('data-open-post')).toBe('post')
    wrapper.unmount()
  })
  it('rechecks authorization before opening a cached media URL', async () => {
    const wrapper = await mountSuspended(ProfileContentGrid, { props: { profileId: 'author', kind: 'photos' }, global: { stubs: { CommunityMediaLightbox: viewer, CommunityPostModal: postModal } } })
    await flushPromises(); visible.value = false
    await wrapper.find('button.group').trigger('click'); await flushPromises()
    expect(wrapper.find('[data-viewer-index]').exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('no longer available')
    wrapper.unmount()
  })
  it('uses both cursor fields, retains pages across tab switches, and ignores a late profile response', async () => {
    const profile = ref('author'), kind = ref<'photos' | 'videos'>('photos')
    let api!: ReturnType<typeof useProfileContent>
    const wrapper = await mountSuspended(defineComponent({ setup() { api = useProfileContent(() => profile.value, () => kind.value); return () => h('div') } }))
    await flushPromises()
    rpc.mockResolvedValueOnce({ data: { posts: [row('second')], next: null }, error: null })
    useState<Record<string, { next: unknown }>>('profile-content-pages').value['viewer:author:photos']!.next = { createdAt: 'same-time', id: 'post' }
    await api.load(true)
    expect(rpc).toHaveBeenLastCalledWith('profile_content_page', expect.objectContaining({ p_before: 'same-time', p_before_id: 'post' }))
    expect(api.page.value.posts.map(post => post.id)).toEqual(['post', 'second'])
    kind.value = 'videos'; await nextTick(); await flushPromises()
    kind.value = 'photos'; await nextTick(); await flushPromises()
    expect(api.page.value.posts.map(post => post.id)).toEqual(['post', 'second'])
    let resolve!: (value: unknown) => void
    rpc.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const late = api.load()
    profile.value = 'other'; await nextTick(); await flushPromises()
    resolve({ data: { posts: [row('OLD_PRIVATE')], next: null }, error: null }); await late
    expect(api.page.value.posts.some(post => post.id === 'OLD_PRIVATE')).toBe(false)
    wrapper.unmount()
  })
  it('clears cached metadata and ignores an in-flight result when the account changes', async () => {
    let api!: ReturnType<typeof useProfileContent>
    const wrapper = await mountSuspended(defineComponent({ setup() { api = useProfileContent(() => 'author', () => 'photos'); return () => h('div') } }))
    await flushPromises()
    let resolve!: (value: unknown) => void
    rpc.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const late = api.load()
    auth.userId.value = 'other-account'; await nextTick(); await flushPromises()
    resolve({ data: { posts: [row('PRIVATE_OLD_ACCOUNT')], next: null }, error: null }); await late
    expect(api.page.value.posts.some(post => post.id === 'PRIVATE_OLD_ACCOUNT')).toBe(false)
    expect(Object.keys(useState<Record<string, unknown>>('profile-content-pages').value).some(key => key.startsWith('viewer:'))).toBe(false)
    wrapper.unmount()
  })
})
