// Getting into rooms and finding them (0210) on screen and in the client:
//   * an invite link's card says what it opens and joins through the link — or says why it
//     can't (expired, revoked…); a room you're already in just opens;
//   * a fresh link is shown once, with Copy; the list counts uses and offers Revoke;
//   * redeem refusals and link state map to what the card says;
//   * room cards name their category.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
import RoomCard from '~/components/community/RoomCard.vue'
import { inviteActive, redeemError } from '~/composables/community/useChatRoomInvites'

const inv = vi.hoisted(() => ({
  preview: vi.fn(),
  redeem: vi.fn(),
  create: vi.fn(),
  revoke: vi.fn(async () => ({})),
  load: vi.fn(async () => {}),
  invites: null as unknown as { value: unknown[] }
}))
vi.mock('~/composables/community/useChatRoomInvites', async (orig) => {
  const vue = await import('vue')
  inv.invites = vue.ref([])
  return {
    ...(await orig<object>()),
    useChatRoomInvites: () => ({ invites: inv.invites, loading: vue.ref(false), load: inv.load, create: inv.create, revoke: inv.revoke, preview: inv.preview, redeem: inv.redeem })
  }
})

mockNuxtImport('useAuth', () => () => ({ userId: ref('me') }))

const okPreview = { status: 'ok', roomId: 'r1', title: 'Inner circle', description: 'Weekly calls', coverUrl: null, coverKind: null, memberCount: 7, inviterName: 'Mo', inviterAvatar: null }

describe('redeemError / inviteActive', () => {
  it('names each refusal', () => {
    expect(redeemError('invite_expired')).toBe('expired')
    expect(redeemError('invite_revoked')).toBe('revoked')
    expect(redeemError('invite_used_up')).toBe('used_up')
    expect(redeemError('banned')).toBe('banned')
    expect(redeemError('too_many_members')).toBe('full')
    expect(redeemError('boom')).toBe('failed')
  })

  it('treats revoked, expired and used-up links as dead', () => {
    const now = Date.parse('2026-11-14T10:00:00Z')
    const base = { revokedAt: null, expiresAt: '2026-11-15T10:00:00Z', maxUses: 2, uses: 1 }
    expect(inviteActive(base, now)).toBe(true)
    expect(inviteActive({ ...base, uses: 2 }, now)).toBe(false)
    expect(inviteActive({ ...base, expiresAt: '2026-11-14T09:00:00Z' }, now)).toBe(false)
    expect(inviteActive({ ...base, revokedAt: '2026-11-14T09:00:00Z' }, now)).toBe(false)
    expect(inviteActive({ ...base, maxUses: null, uses: 999 }, now)).toBe(true)
  })
})

describe('CommunityRoomInviteCard', () => {
  beforeEach(() => {
    inv.preview.mockReset()
    inv.redeem.mockReset()
  })

  it('shows the room and who invited you, then joins through the link', async () => {
    inv.preview.mockResolvedValueOnce(okPreview)
    inv.redeem.mockResolvedValueOnce({ roomId: 'r1' })
    const { default: Card } = await import('~/components/community/RoomInviteCard.vue')
    const wrapper = await mountSuspended(Card, { props: { token: 'tok' }, attachTo: document.body })
    try {
      await flushPromises()
      const card = document.body.querySelector('[data-testid="room-invite-card"]')!
      expect(card.textContent).toContain('Inner circle')
      expect(card.textContent).toContain('Invited by Mo')
      ;(document.body.querySelector('[data-testid="room-invite-join"]') as HTMLButtonElement).click()
      await flushPromises()
      expect(inv.redeem).toHaveBeenCalledWith('tok')
      expect(wrapper.emitted('joined')?.[0]).toEqual(['r1'])
    } finally {
      wrapper.unmount()
    }
  })

  it('says why a dead link can\'t be used, without the room', async () => {
    inv.preview.mockResolvedValueOnce({ ...okPreview, status: 'expired', title: null })
    const { default: Card } = await import('~/components/community/RoomInviteCard.vue')
    const wrapper = await mountSuspended(Card, { props: { token: 'old' }, attachTo: document.body })
    try {
      await flushPromises()
      const card = document.body.querySelector('[data-testid="room-invite-card"]')!
      expect(card.textContent).toContain('This invite has expired.')
      expect(document.body.querySelector('[data-testid="room-invite-join"]')).toBeNull()
    } finally {
      wrapper.unmount()
    }
  })
})

describe('CommunityChatRoomInvites', () => {
  it('shows a new link once, with Copy, and lists links with their uses', async () => {
    inv.create.mockResolvedValueOnce({ token: 'abc123' })
    inv.invites.value = [{ id: 'i1', label: null, createdAt: '2026-11-14T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', maxUses: 10, uses: 3, revokedAt: null }]
    const { default: Invites } = await import('~/components/community/ChatRoomInvites.vue')
    const wrapper = await mountSuspended(Invites, { props: { roomId: 'r1' } })
    expect(wrapper.text()).toContain('Used 3 of 10')
    await wrapper.find('[data-testid="room-invite-create"]').trigger('click')
    await flushPromises()
    expect(inv.create).toHaveBeenCalledWith(168, null)
    expect(wrapper.find('[data-testid="room-invite-link"]').text()).toContain('invite=abc123')
    await wrapper.findAll('button').find((b) => b.text() === 'Revoke')!.trigger('click')
    expect(inv.revoke).toHaveBeenCalledWith('i1')
  })
})

describe('CommunityRoomCard — category', () => {
  it('names what the room is about', async () => {
    const wrapper = await mountSuspended(RoomCard, {
      props: { room: { id: 'r1', title: 'Desk', description: null, coverUrl: null, coverKind: null, memberCount: 2, onlineCount: 0, assetCount: 0, messageCount: 0, category: 'crypto' } }
    })
    expect(wrapper.find('[data-testid="room-card-category"]').text()).toContain('Crypto')
  })

  it('ignores a category it doesn\'t know', async () => {
    const wrapper = await mountSuspended(RoomCard, {
      props: { room: { id: 'r1', title: 'Desk', description: null, coverUrl: null, coverKind: null, memberCount: 2, onlineCount: 0, assetCount: 0, messageCount: 0, category: 'nonsense' } }
    })
    expect(wrapper.find('[data-testid="room-card-category"]').exists()).toBe(false)
  })
})
