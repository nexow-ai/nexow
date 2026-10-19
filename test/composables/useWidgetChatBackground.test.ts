// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { __resetWidgetChatBackground, useWidgetChatBackground } from '~/composables/widgets/useWidgetChatBackground'
import { CHAT_BACKGROUND_KEY, DEFAULT_BACKGROUND_DIM } from '~/widgets/chatBackgrounds'

const image = { id: 'i1', url: 'https://upload.wikimedia.org/a.jpg', thumb: 'https://upload.wikimedia.org/a-t.jpg', title: 'A', width: 10, height: 5 }

describe('useWidgetChatBackground', () => {
  beforeEach(() => {
    localStorage.clear()
    __resetWidgetChatBackground()
  })

  it('starts from storage, parsing junk to none', () => {
    localStorage.setItem(CHAT_BACKGROUND_KEY, 'not json')
    expect(useWidgetChatBackground().choice.value).toEqual({ mode: 'none' })
    __resetWidgetChatBackground()
    localStorage.setItem(CHAT_BACKGROUND_KEY, JSON.stringify({ mode: 'image', image: { url: 'http://insecure' } }))
    expect(useWidgetChatBackground().choice.value.mode).toBe('none')
  })

  it('pick persists with the default dim, setDim clamps and persists, clear removes the key', async () => {
    const bg = useWidgetChatBackground()
    bg.pick(image)
    await nextTick()
    expect(bg.choice.value).toMatchObject({ mode: 'image', dim: DEFAULT_BACKGROUND_DIM, image: { id: 'i1' } })
    expect(JSON.parse(localStorage.getItem(CHAT_BACKGROUND_KEY)!)).toMatchObject({ mode: 'image', image: { url: image.url } })
    bg.setDim(1.5)
    await nextTick()
    expect(bg.choice.value.dim).toBe(1)
    bg.clear()
    await nextTick()
    expect(localStorage.getItem(CHAT_BACKGROUND_KEY)).toBeNull()
    // Shared across callers.
    expect(useWidgetChatBackground().choice.value.mode).toBe('none')
  })
})
