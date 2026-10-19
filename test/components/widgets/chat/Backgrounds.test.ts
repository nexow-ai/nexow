import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatBackgrounds from '~/components/widgets/chat/Backgrounds.vue'
import { __resetWidgetChatBackground, useWidgetChatBackground } from '~/composables/widgets/useWidgetChatBackground'
import { CHAT_BACKGROUND_KEY } from '~/widgets/chatBackgrounds'

const fetchMock = vi.fn()
vi.stubGlobal('$fetch', fetchMock)

const commonsPage = {
  query: {
    pages: {
      1: { pageid: 1, title: 'File:Sky.jpg', imageinfo: [{ mime: 'image/jpeg', url: 'https://upload.wikimedia.org/sky.jpg', thumburl: 'https://upload.wikimedia.org/sky-t.jpg', width: 3000, height: 2000, extmetadata: { Artist: { value: 'Ann' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] },
      2: { pageid: 2, title: 'File:Sea.jpg', imageinfo: [{ mime: 'image/jpeg', url: 'https://upload.wikimedia.org/sea.jpg', thumburl: 'https://upload.wikimedia.org/sea-t.jpg', width: 3000, height: 2000 }] }
    }
  }
}

describe('WidgetsChatBackgrounds', () => {
  beforeEach(() => {
    localStorage.removeItem(CHAT_BACKGROUND_KEY)
    __resetWidgetChatBackground()
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(commonsPage)
  })

  it('renders the categories, loads the first one from Commons, applies a click and clears on None', async () => {
    const w = await mountSuspended(WidgetsChatBackgrounds)
    await nextTick(); await nextTick()
    expect(w.findAll('.wc-bg-cat').map((c) => c.text())).toContain('Space')
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('commons.wikimedia.org'))
    const thumbs = w.findAll('.wc-bg-thumb')
    expect(thumbs.length).toBeGreaterThan(0)
    await thumbs[0]!.trigger('click')
    const bg = useWidgetChatBackground()
    expect(bg.choice.value.mode).toBe('image')
    expect(bg.choice.value.image?.url).toMatch(/^https:\/\//)
    expect(JSON.parse(localStorage.getItem(CHAT_BACKGROUND_KEY)!).mode).toBe('image')
    await nextTick()
    expect(w.find('.wc-bg-credit').exists()).toBe(true)
    await w.find('.wc-bg-none').trigger('click')
    expect(bg.choice.value.mode).toBe('none')
    expect(localStorage.getItem(CHAT_BACKGROUND_KEY)).toBeNull()
  })

  it('switching category refetches; a failed fetch says so', async () => {
    const w = await mountSuspended(WidgetsChatBackgrounds)
    await nextTick()
    fetchMock.mockRejectedValueOnce(new Error('down'))
    await w.findAll('.wc-bg-cat')[2]!.trigger('click')
    await nextTick(); await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(w.find('.wc-bg-note').text()).toContain('Could not reach')
  })
})
