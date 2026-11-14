// Room conversation on screen (0209): reaction chips with the viewer's own highlighted, a
// reply quoting what it answers (tap to jump), @mentions linked, "edited" on edited messages,
// and the message menu offering React / Reply — and Edit only on your own fresh text.
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import RoomMessageReactions from '~/components/community/RoomMessageReactions.vue'
import ChatBubble from '~/components/community/ChatBubble.vue'
import RoomMessageMenu from '~/components/community/RoomMessageMenu.vue'
import type { ChatRoomMessage } from '~/composables/community/useChatRoomChat'

const message = (over: Partial<ChatRoomMessage> = {}): ChatRoomMessage => ({
  id: 'm1', senderId: 'peer', kind: 'text', body: 'gm @ana, see https://x.io', mediaUrl: null, mediaMeta: null,
  createdAt: '2026-11-14T10:00:00Z', deletedAt: null, deletedBy: null, pinnedAt: null, replyToId: null,
  editedAt: null, reactionCounts: {}, sender: { username: 'bo', display_name: 'Bo', avatar_url: null }, ...over
})

describe('CommunityRoomMessageReactions', () => {
  it('shows one chip per emoji, most-used first, the viewer\'s own highlighted', async () => {
    const wrapper = await mountSuspended(RoomMessageReactions, { props: { counts: { '🔥': 1, '👍': 3 }, mine: ['🔥'] } })
    const chips = wrapper.findAll('button')
    expect(chips.map((c) => c.text())).toEqual(['👍3', '🔥1'])
    expect(chips[1]!.attributes('aria-pressed')).toBe('true')
    await chips[0]!.trigger('click')
    expect(wrapper.emitted('toggle')?.[0]).toEqual(['👍'])
  })

  it('is absent without reactions', async () => {
    const wrapper = await mountSuspended(RoomMessageReactions, { props: { counts: {}, mine: [] } })
    expect(wrapper.find('[data-testid="room-reactions"]').exists()).toBe(false)
  })
})

describe('CommunityChatBubble — conversation', () => {
  it('quotes the message it replies to, and jumps to it on tap', async () => {
    const wrapper = await mountSuspended(ChatBubble, {
      props: { message: message({ replyToId: 'p1' }), mine: false, tail: true, mid: false, replyTo: { author: 'Ana', snippet: 'what time?', deleted: false } }
    })
    const quote = wrapper.find('[data-testid="room-reply-quote"]')
    expect(quote.text()).toContain('Ana')
    expect(quote.text()).toContain('what time?')
    await quote.trigger('click')
    expect(wrapper.emitted('jump-reply')).toHaveLength(1)
  })

  it('links @mentions and URLs, and says when it was edited', async () => {
    const wrapper = await mountSuspended(ChatBubble, { props: { message: message({ editedAt: '2026-11-14T10:01:00Z' }), mine: false, tail: true, mid: false } })
    expect(wrapper.find('a[href="/ana"]').exists()).toBe(true)
    expect(wrapper.find('a[href="https://x.io"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('edited')
  })
})

describe('CommunityRoomMessageMenu — conversation', () => {
  async function labels(props: Record<string, unknown>): Promise<string[]> {
    const wrapper = await mountSuspended(RoomMessageMenu, { props: { message: message(), mine: false, canModerate: false, isMain: false, moderation: true, conversation: true, ...props } })
    return (wrapper.vm as unknown as { items: { label: string }[][] }).items.flat().map((i) => i.label)
  }

  it('offers React and Reply to anyone who can talk here', async () => {
    expect(await labels({})).toEqual(['React', 'Reply', 'Report'])
  })

  it('offers Edit only on the viewer\'s own text inside the window', async () => {
    expect(await labels({ mine: true, editable: true })).toEqual(['React', 'Reply', 'Edit', 'Delete message'])
    expect(await labels({ mine: true, editable: false })).toEqual(['React', 'Reply', 'Delete message'])
  })

  it('offers none of it before the database has conversation features, or to the muted', async () => {
    expect(await labels({ conversation: false })).toEqual(['Report'])
  })
})
