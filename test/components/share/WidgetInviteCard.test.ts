// A privately sent widget as the recipient meets it — in the message that
// carried the link (ShareWidgetInviteCard) and in the notifications inbox
// (ShareWidgetInviteNotification). Both read ONE store, which is the point:
//
//   * the answers are on the card itself (Add to my screen / Open / Decline), so
//     nobody has to open a page to add a widget;
//   * adding puts the copy on the current screen when the canvas is showing, and
//     hands off to the `/?widget=<id>` deep link anywhere else;
//   * once answered, the outcome stays visible and the answers are gone;
//   * an answer given on one surface is what the other one shows;
//   * the sender's card is one link to what they sent, with the recipient's
//     answer on it — never an Add or a Decline.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetInviteCard from '~/components/share/WidgetInviteCard.vue'
import WidgetInviteNotification from '~/components/share/WidgetInviteNotification.vue'
import { inviteStatus, type WidgetInvite } from '~/utils/share/widgetShareInvite'
import type { WidgetInviteEntry } from '~/composables/share/useWidgetShareInvites'

enableAutoUnmount(afterEach)

const ID = '11111111-2222-4333-8444-555555555555'

const m = vi.hoisted(() => ({
  viewer: 'me',
  path: '/',
  accept: vi.fn(),
  decline: vi.fn(),
  ensure: vi.fn(async () => {}),
  markSeen: vi.fn(),
  dismiss: vi.fn(),
  placeOwnWidget: vi.fn(),
  navigateTo: vi.fn(),
  notify: vi.fn(),
  openCommunityProfile: vi.fn()
}))

const entries = ref<Record<string, WidgetInviteEntry>>({})
const declinedIds = ref<string[]>([])
const seenIds = ref<string[]>([])

mockNuxtImport('useWidgetShareInvites', () => () => ({
  entries,
  declinedIds,
  seenIds,
  incomingIds: ref([ID]),
  arrival: ref(null),
  unseenCount: computed(() => 0),
  statusOf: (id: string) => inviteStatus(entries.value[id]?.load, entries.value[id]?.invite, declinedIds.value.includes(id)),
  ensure: m.ensure,
  accept: m.accept,
  decline: m.decline,
  markSeen: m.markSeen,
  dismiss: m.dismiss
}))
mockNuxtImport('useAuth', () => () => ({ userId: ref(m.viewer), isAuthenticated: ref(true) }))
mockNuxtImport('useRoute', () => () => ({ path: m.path, params: {}, query: {} }))
mockNuxtImport('useDashboards', () => () => ({ placeOwnWidget: m.placeOwnWidget }))
mockNuxtImport('useCommunity', () => () => ({ openCommunityProfile: m.openCommunityProfile }))
mockNuxtImport('navigateTo', () => m.navigateTo)
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: m.notify
}))

function invite(over: Partial<WidgetInvite> = {}): WidgetInvite {
  return {
    id: ID,
    senderId: 'alice',
    recipientId: 'me',
    title: 'Revenue monitor',
    createdAt: new Date().toISOString(),
    acceptedAt: null,
    acceptedWidgetId: null,
    iconUrl: 'https://cdn/icon.jpg',
    sender: { id: 'alice', username: 'alice', display_name: 'Alice', avatar_url: 'https://cdn/alice.png' },
    recipient: { id: 'me', username: 'me', display_name: 'Me', avatar_url: null },
    ...over
  }
}

function set(over: Partial<WidgetInviteEntry> = {}, inv: WidgetInvite | null = invite()) {
  entries.value = { [ID]: { load: 'ready', invite: inv, busy: null, fetchedAt: Date.now(), ...over } }
}

/** What the real store does on a successful accept. */
function acceptSucceeds() {
  m.accept.mockImplementation(async () => {
    set({}, invite({ acceptedWidgetId: 'widget-9', acceptedAt: new Date().toISOString() }))
    return { ok: true, widgetId: 'widget-9' }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  m.viewer = 'me'
  m.path = '/'
  entries.value = {}
  declinedIds.value = []
  seenIds.value = []
  m.placeOwnWidget.mockResolvedValue('placed')
})

describe('ShareWidgetInviteCard (in a message)', () => {
  const mountCard = (props: Record<string, unknown> = {}) =>
    mountSuspended(WidgetInviteCard, { props: { shareId: ID, title: 'Revenue monitor', ...props } })

  it('asks the store for its share, and is a working link while that loads', async () => {
    const wrapper = await mountCard()
    expect(m.ensure).toHaveBeenCalledWith(ID)
    const card = wrapper.find('[data-testid="widget-share-card"]')
    expect(card.attributes('href')).toBe(`/ws/${ID}`)
    expect(card.text()).toContain('Revenue monitor')
  })

  it('shows picture, title, sender and the three answers to the recipient', async () => {
    set()
    const wrapper = await mountCard()
    const card = wrapper.find('[data-testid="widget-share-card"]')
    expect(card.attributes('data-status')).toBe('pending')
    expect(card.find('img').attributes('src')).toBe('https://cdn/icon.jpg')
    expect(card.text()).toContain('Revenue monitor')
    expect(card.text()).toContain('Sent privately by Alice')
    expect(wrapper.find('[data-testid="widget-invite-add"]').text()).toBe('Add to my screen')
    expect(wrapper.find('[data-testid="widget-invite-preview"]').attributes('href')).toBe(`/ws/${ID}`)
    expect(wrapper.find('[data-testid="widget-invite-decline"]').text()).toBe('Decline')
  })

  it('adds onto the current screen without leaving it, then shows "added" and only Open', async () => {
    set()
    acceptSucceeds()
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="widget-invite-add"]').trigger('click')
    await flushPromises()
    expect(m.accept).toHaveBeenCalledWith(ID)
    expect(m.placeOwnWidget).toHaveBeenCalledWith('widget-9')
    expect(m.navigateTo).not.toHaveBeenCalled()
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'success', title: 'Revenue monitor is on your screen' }))
    expect(wrapper.find('[data-testid="widget-share-card"]').attributes('data-status')).toBe('added')
    expect(wrapper.find('[data-testid="widget-invite-status"]').text()).toBe('Added to your widgets')
    expect(wrapper.find('[data-testid="widget-invite-add"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="widget-invite-decline"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="widget-invite-open"]').exists()).toBe(true)
    expect(wrapper.emitted('resize')).toBeTruthy()
  })

  it('hands off to the canvas deep link when the canvas is not the page showing', async () => {
    m.path = '/community'
    set()
    acceptSucceeds()
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="widget-invite-add"]').trigger('click')
    await flushPromises()
    expect(m.placeOwnWidget).not.toHaveBeenCalled()
    expect(m.navigateTo).toHaveBeenCalledWith('/?widget=widget-9', { external: true })
  })

  it('says so when the copy was filed but this screen cannot take it', async () => {
    vi.useFakeTimers()
    try {
      m.placeOwnWidget.mockResolvedValue('blocked')
      set()
      acceptSucceeds()
      const wrapper = await mountCard()
      await wrapper.find('[data-testid="widget-invite-add"]').trigger('click')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', title: 'Added to your widgets' }))
      expect(wrapper.find('[data-testid="widget-share-card"]').attributes('data-status')).toBe('added')
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a failed add and leaves the invitation answerable', async () => {
    set()
    m.accept.mockResolvedValue({ ok: false, problem: 'network' })
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="widget-invite-add"]').trigger('click')
    await flushPromises()
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', title: 'Couldn\'t add this widget.' }))
    expect(m.placeOwnWidget).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="widget-invite-add"]').exists()).toBe(true)
  })

  it('declines, then reads "declined" with nothing left to press', async () => {
    set()
    m.decline.mockImplementation(async () => {
      declinedIds.value = [ID]
      set({ load: 'gone' })
      return { ok: true }
    })
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="widget-invite-decline"]').trigger('click')
    await flushPromises()
    expect(m.decline).toHaveBeenCalledWith(ID)
    const card = wrapper.find('[data-testid="widget-share-card"]')
    expect(card.attributes('data-status')).toBe('declined')
    expect(card.text()).toContain('You declined this invitation')
    expect(card.findAll('button')).toHaveLength(0)
    expect(card.element.tagName).not.toBe('A')
  })

  it('reads "no longer available" for a share that was taken back, keeping the message\'s title', async () => {
    set({ load: 'gone' }, null)
    const wrapper = await mountCard()
    const card = wrapper.find('[data-testid="widget-share-card"]')
    expect(card.attributes('data-status')).toBe('unavailable')
    expect(card.text()).toContain('Revenue monitor')
    expect(card.text()).toContain('No longer available')
    expect(card.findAll('button')).toHaveLength(0)
  })

  it('gives the sender one link with the recipient\'s answer on it, and no answers of their own', async () => {
    m.viewer = 'alice'
    set()
    const wrapper = await mountCard({ mine: true })
    const card = wrapper.find('[data-testid="widget-share-card"]')
    expect(card.attributes('href')).toBe(`/ws/${ID}`)
    expect(card.text()).toContain('Sent to Me · not added yet')
    expect(wrapper.find('[data-testid="widget-invite-add"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="widget-invite-decline"]').exists()).toBe(false)

    set({}, invite({ acceptedWidgetId: 'widget-9' }))
    await nextTick()
    expect(card.text()).toContain('Me added it')
  })
})

describe('ShareWidgetInviteNotification (in the inbox)', () => {
  const mountRow = () => mountSuspended(WidgetInviteNotification, { props: { shareId: ID } })

  it('says who invited the viewer to which widget, with avatar, picture and the answers', async () => {
    set()
    const wrapper = await mountRow()
    expect(wrapper.find('[data-testid="widget-invite-sentence"]').text()).toBe('Alice sent you a widget')
    expect(wrapper.text()).toContain('Revenue monitor')
    expect(wrapper.html()).toContain('https://cdn/alice.png')
    expect(wrapper.find('[data-testid="widget-invite-thumb"] img').attributes('src')).toBe('https://cdn/icon.jpg')
    expect(wrapper.find('[data-testid="widget-invite-add"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="widget-invite-preview"]').attributes('href')).toBe(`/ws/${ID}`)
    expect(wrapper.find('[data-testid="widget-invite-decline"]').exists()).toBe(true)
    // Unanswered: it cannot be dismissed away, only answered.
    expect(wrapper.find('[data-testid="widget-invite-dismiss"]').exists()).toBe(false)
  })

  it('adds from the row, closes the popup over the canvas, and keeps the outcome on the row', async () => {
    set()
    acceptSucceeds()
    const wrapper = await mountRow()
    await wrapper.find('[data-testid="widget-invite-add"]').trigger('click')
    await flushPromises()
    expect(m.placeOwnWidget).toHaveBeenCalledWith('widget-9')
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.find('[data-testid="widget-invite-status"]').text()).toBe('Added to your widgets')
    expect(wrapper.find('[data-testid="widget-invite-dismiss"]').exists()).toBe(true)
  })

  it('shows what was answered on another surface — the same store, the same state', async () => {
    set()
    const row = await mountRow()
    const card = await mountSuspended(WidgetInviteCard, { props: { shareId: ID } })
    // Declined from the message card:
    m.decline.mockImplementation(async () => {
      declinedIds.value = [ID]
      set({ load: 'gone' })
      return { ok: true }
    })
    await card.find('[data-testid="widget-invite-decline"]').trigger('click')
    await flushPromises()
    expect(row.attributes('data-status')).toBe('declined')
    expect(row.find('[data-testid="widget-invite-status"]').text()).toBe('You declined this invitation')
    expect(row.find('[data-testid="widget-invite-add"]').exists()).toBe(false)
  })

  it('opens the sender\'s profile from the avatar and marks the invitation looked at', async () => {
    set()
    const wrapper = await mountRow()
    await wrapper.find('button[aria-label="Alice"]').trigger('click')
    expect(m.markSeen).toHaveBeenCalledWith(ID)
    expect(m.openCommunityProfile).toHaveBeenCalledWith('alice')
  })
})
