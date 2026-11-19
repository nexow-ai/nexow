// One message bubble, shared by the 1:1 and the group thread. It promises three
// things: emoji art is painted bare (no slab), links inside a body become real
// anchors while the surrounding text keeps its shape, and the corner shaping is
// driven by the caller's run flags so a burst of messages reads as one column.
// The author label is group-only, and image previews have to tell the thread
// when they land (the list grows after layout has settled).

import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import MessagesBubble from '~/components/account/MessagesBubble.vue'
import type { BubbleContent } from '~/utils/community/chatRows'

// The share itself is not read here: the store is held at "not known yet", the
// state every card starts in.
mockNuxtImport('useWidgetShareInvites', () => () => ({
  entries: ref({}),
  declinedIds: ref([]),
  seenIds: ref([]),
  statusOf: () => 'loading',
  ensure: async () => {},
  accept: async () => ({ ok: false }),
  decline: async () => ({ ok: false }),
  markSeen: () => {}
}))

function content(over: Partial<BubbleContent> = {}): BubbleContent {
  return { jumbo: null, segments: [], images: [], ...over }
}

function text(value: string): BubbleContent {
  return content({ segments: [{ type: 'text', value }] })
}

describe('AccountMessagesBubble', () => {
  it('draws a widget sent privately as a card that opens its page', async () => {
    // The card's own states and answers are ShareWidgetInviteCard's promise
    // (test/components/share/WidgetInviteCard.test.ts); the bubble's is to hand
    // it the share and the title the message carries, and to stay a working
    // link to the share before anything about it is known.
    const id = '11111111-2222-4333-8444-555555555555'
    const wrapper = await mountSuspended(MessagesBubble, {
      props: { content: content({ widgetShare: { shareId: id, title: 'Revenue monitor' } }), mine: false, tail: true, mid: false }
    })
    const card = wrapper.find('[data-testid="widget-share-card"]')
    expect(card.exists()).toBe(true)
    expect(card.attributes('href')).toBe(`/ws/${id}`)
    expect(card.text()).toContain('Revenue monitor')
  })

  it('paints emoji art bare — no bubble slab around it', async () => {
    const wrapper = await mountSuspended(MessagesBubble, {
      props: { content: content({ jumbo: '🚀🌕' }), mine: false, tail: true, mid: false }
    })
    const sticker = wrapper.find('.dm-sticker')
    expect(sticker.exists()).toBe(true)
    expect(sticker.text()).toBe('🚀🌕')
    expect(wrapper.find('.dm-bubble').exists()).toBe(false)
  })

  it('paints a picked sticker bare too, and tells the thread when it lands', async () => {
    const url = 'https://static.klipy.com/ii/a/0f/ab/1Sv8sUEx.gif'
    const wrapper = await mountSuspended(MessagesBubble, {
      props: { content: content({ sticker: url }), mine: true, tail: true, mid: false }
    })
    const img = wrapper.find('img.dm-sticker-img')
    expect(img.attributes('src')).toBe(url)
    expect(img.attributes('alt')).toBe('Sticker')
    expect(wrapper.find('.dm-bubble').exists()).toBe(false)
    await img.trigger('load')
    expect(wrapper.emitted('media-load')).toHaveLength(1)
  })

  it('says a message was deleted, in the viewer\'s own words when it was theirs', async () => {
    const theirs = await mountSuspended(MessagesBubble, {
      props: { content: content({ deleted: true }), mine: false, tail: true, mid: false }
    })
    expect(theirs.find('.dm-bubble-deleted').text()).toBe('This message was deleted')
    const mine = await mountSuspended(MessagesBubble, {
      props: { content: content({ deleted: true }), mine: true, tail: true, mid: false }
    })
    expect(mine.text()).toBe('You deleted this message')
  })

  it('marks an edited message', async () => {
    const wrapper = await mountSuspended(MessagesBubble, {
      props: { content: { ...text('fixed'), edited: true }, mine: true, tail: true, mid: false }
    })
    expect(wrapper.find('.dm-edited').text()).toBe('edited')
  })

  it('linkifies link segments and leaves the surrounding text intact', async () => {
    const wrapper = await mountSuspended(MessagesBubble, {
      props: {
        content: content({
          segments: [
            { type: 'text', value: 'see ' },
            { type: 'link', value: 'https://nexow.ai/docs' },
            { type: 'text', value: ' now' }
          ]
        }),
        mine: false,
        tail: true,
        mid: false
      }
    })
    const link = wrapper.find('a')
    expect(link.attributes('href')).toBe('https://nexow.ai/docs')
    expect(link.attributes('target')).toBe('_blank')
    // An untrusted body must never hand the opener window over.
    expect(link.attributes('rel')).toBe('noopener noreferrer')
    expect(wrapper.text()).toContain('see')
    expect(wrapper.text()).toContain('now')
  })

  it('renders a plain body with no anchors at all', async () => {
    const wrapper = await mountSuspended(MessagesBubble, {
      props: { content: text('just words'), mine: false, tail: true, mid: false }
    })
    expect(wrapper.text()).toContain('just words')
    expect(wrapper.findAll('a')).toHaveLength(0)
  })

  it('shapes the corners from the run flags, not from who sent it', async () => {
    // Last line of the viewer's own run.
    const tail = await mountSuspended(MessagesBubble, {
      props: { content: text('a'), mine: true, tail: true, mid: false }
    })
    const tailClasses = tail.find('.dm-bubble').classes()
    expect(tailClasses).toContain('dm-bubble-me')
    expect(tailClasses).toContain('dm-bubble-tail')
    expect(tailClasses).not.toContain('dm-bubble-mid')

    // A line continuing someone else's run: neither first nor last.
    const mid = await mountSuspended(MessagesBubble, {
      props: { content: text('b'), mine: false, tail: false, mid: true }
    })
    const midClasses = mid.find('.dm-bubble').classes()
    expect(midClasses).toContain('dm-bubble-them')
    expect(midClasses).toContain('dm-bubble-mid')
    expect(midClasses).not.toContain('dm-bubble-tail')
  })

  it('only animates the lines that landed while the thread was open', async () => {
    const still = await mountSuspended(MessagesBubble, {
      props: { content: text('history'), mine: false, tail: true, mid: false }
    })
    expect(still.find('.dm-bubble').classes()).not.toContain('dm-bubble-in')

    const fresh = await mountSuspended(MessagesBubble, {
      props: { content: text('new'), mine: false, tail: true, mid: false, animate: true }
    })
    expect(fresh.find('.dm-bubble').classes()).toContain('dm-bubble-in')

    // Sticker art animates too, on its own element.
    const sticker = await mountSuspended(MessagesBubble, {
      props: { content: content({ jumbo: '🎉' }), mine: false, tail: true, mid: false, animate: true }
    })
    expect(sticker.find('.dm-sticker').classes()).toContain('dm-bubble-in')
  })

  it('labels the author only when the caller asks for it', async () => {
    const unlabelled = await mountSuspended(MessagesBubble, {
      props: { content: text('hi'), mine: false, tail: true, mid: false }
    })
    expect(unlabelled.text()).toBe('hi')

    const labelled = await mountSuspended(MessagesBubble, {
      props: { content: text('hi'), mine: false, tail: false, mid: false, authorName: 'Ada' }
    })
    expect(labelled.text()).toContain('Ada')
    expect(labelled.text()).toContain('hi')
  })

  it('previews images, links each to itself and reports when one lands', async () => {
    const wrapper = await mountSuspended(MessagesBubble, {
      props: {
        content: content({ images: ['https://cdn.test/a.png', 'https://cdn.test/b.jpg'] }),
        mine: false,
        tail: true,
        mid: false
      }
    })
    const imgs = wrapper.findAll('img')
    expect(imgs.map((i) => i.attributes('src'))).toEqual(['https://cdn.test/a.png', 'https://cdn.test/b.jpg'])
    expect(wrapper.findAll('a').map((a) => a.attributes('href'))).toEqual([
      'https://cdn.test/a.png',
      'https://cdn.test/b.jpg'
    ])
    // Images load lazily and out of band — the thread re-runs follow() on this.
    await imgs[0]!.trigger('load')
    expect(wrapper.emitted('media-load')).toHaveLength(1)
  })

  it('spaces an image from the text above it, but not when it is the whole message', async () => {
    const alone = await mountSuspended(MessagesBubble, {
      props: { content: content({ images: ['https://cdn.test/a.png'] }), mine: true, tail: true, mid: false }
    })
    expect(alone.find('a').classes()).not.toContain('mt-1.5')

    const withText = await mountSuspended(MessagesBubble, {
      props: {
        content: content({ segments: [{ type: 'text', value: 'look' }], images: ['https://cdn.test/a.png'] }),
        mine: true,
        tail: true,
        mid: false
      }
    })
    expect(withText.find('a').classes()).toContain('mt-1.5')
  })
})

describe('AccountMessagesBubble attachments', () => {
  it('shows a private photo through a signed URL, labelled for screen readers', async () => {
    const { resetDmMediaUrlCache } = await import('~/composables/community/useDmMediaUrl')
    resetDmMediaUrlCache()
    const wrapper = await mountSuspended(MessagesBubble, {
      props: {
        content: content({
          attachments: [{ path: 'dm/a_b/a/p.jpg', kind: 'image', mime: 'image/jpeg', size: 1, width: 4, height: 3 }]
        }),
        mine: true,
        tail: true,
        mid: false
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()
    const holder = wrapper.find('.dm-attachment')
    expect(holder.exists()).toBe(true)
    expect(holder.attributes('style')).toContain('aspect-ratio: 4 / 3')
    expect(wrapper.find('[aria-label], img[alt]').exists()).toBe(true)
  })
})
