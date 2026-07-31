import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AuthorChip from '~/components/community/AuthorChip.vue'

// Attribution you can't act on is a dead end: the chip turns a recorded handle into a
// person — their picture, a link to their profile, and the ONE action the server would
// actually allow with them.

const profile = ref<Record<string, unknown> | null>({
  id: 'alice-id',
  username: 'alice',
  display_name: 'Alice',
  avatar_url: 'https://example.test/alice.png'
})
const action = ref<'none' | 'self' | 'dm' | 'connect' | 'pending'>('connect')
const resolve = vi.fn(async () => {})
const ensureRelations = vi.fn(async () => {})
const openProfile = vi.fn()
const dm = vi.fn()
const connect = vi.fn(async () => ({}) as { error?: string })

vi.mock('~/composables/community/useAuthorDirectory', () => ({
  useAuthorDirectory: () => ({
    resolve,
    ensureRelations,
    openProfile,
    dm,
    connect,
    profile: () => profile.value,
    action: () => action.value
  })
}))

const stubs = {
  UAvatar: { props: ['src', 'alt', 'size'], template: '<img class="avatar" :src="src" :alt="alt">' },
  UIcon: { props: ['name'], template: '<i class="icon" :data-icon="name" />' },
  UTooltip: { props: ['text'], template: '<div><slot /></div>' }
}

async function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(AuthorChip, {
    props: { authorId: 'alice-id', authorUsername: 'alice', ...props },
    global: { stubs }
  })
}

beforeEach(() => {
  profile.value = {
    id: 'alice-id',
    username: 'alice',
    display_name: 'Alice',
    avatar_url: 'https://example.test/alice.png'
  }
  action.value = 'connect'
  vi.clearAllMocks()
})

describe('CommunityAuthorChip', () => {
  it('shows the author’s picture and handle, and opens their public profile', async () => {
    const wrapper = await mount()

    expect(wrapper.find('img.avatar').attributes('src')).toBe('https://example.test/alice.png')
    expect(wrapper.text()).toContain('@alice')

    await wrapper.find('.author-chip-id').trigger('click')
    expect(openProfile).toHaveBeenCalledWith('alice-id', 'alice')
  })

  // The handle is denormalized onto the commit precisely so a widget keeps naming its
  // author when the profile can't be read — a deleted account, or one this viewer
  // can't see.
  it('falls back to the handle recorded on the commit when the profile is unknown', async () => {
    profile.value = null
    const wrapper = await mount({ authorUsername: 'ghost' })
    expect(wrapper.text()).toContain('@ghost')
    expect(wrapper.find('img.avatar').attributes('src')).toBeUndefined()
  })

  it('offers a message button for someone who can receive one', async () => {
    action.value = 'dm'
    const wrapper = await mount()

    const button = wrapper.find('.author-chip-action')
    expect(button.find('.icon').attributes('data-icon')).toBe('i-lucide-message-circle')
    await button.trigger('click')
    expect(dm).toHaveBeenCalledWith('alice-id', 'alice')
    expect(connect).not.toHaveBeenCalled()
  })

  it('offers a connection request to someone who cannot yet be messaged', async () => {
    const wrapper = await mount()

    const button = wrapper.find('.author-chip-action')
    expect(button.find('.icon').attributes('data-icon')).toBe('i-lucide-user-plus')
    await button.trigger('click')
    expect(connect).toHaveBeenCalledWith('alice-id')
    expect(dm).not.toHaveBeenCalled()
  })

  // Asking twice is not an action.
  it('shows a pending marker instead of a second request', async () => {
    action.value = 'pending'
    const wrapper = await mount()
    expect(wrapper.find('.author-chip-action--inert').exists()).toBe(true)
    expect(wrapper.find('button.author-chip-action').exists()).toBe(false)
  })

  it('offers nothing at all on your own commits', async () => {
    action.value = 'self'
    const wrapper = await mount()
    expect(wrapper.find('.author-chip-action').exists()).toBe(false)
    // …but still shows who it was.
    expect(wrapper.text()).toContain('@alice')
  })

  // A commit made signed-out or in privacy mode names nobody: there is no profile to
  // open and nobody to message, and pretending otherwise leads nowhere.
  it('renders an unattributed commit as inert', async () => {
    action.value = 'none'
    profile.value = null
    const wrapper = await mount({ authorId: undefined, authorUsername: null })

    expect(wrapper.find('.author-chip-action').exists()).toBe(false)
    expect(wrapper.find('button.author-chip-id').exists()).toBe(false)
    expect(wrapper.text()).toContain('unknown')
  })

  it('counts repeat contributions, but not a single one', async () => {
    expect((await mount({ count: 4 })).find('.author-chip-count').text()).toBe('4')
    expect((await mount({ count: 1 })).find('.author-chip-count').exists()).toBe(false)
  })
})
