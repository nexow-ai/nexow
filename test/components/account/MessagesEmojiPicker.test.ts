// The DM emoji/sticker picker. One component serves two callers, and the whole
// point is that they get DIFFERENT panels: the composer may send sticker art,
// the per-bubble reaction bar may not (you react with an emoji). Beyond that it
// promises a rail of categories over one grid, a "Recent" tab that only exists
// while it has contents (and survives to the next use), and the right closing
// behaviour per kind — an emoji leaves the panel open so you can add another,
// a sticker IS the message, so picking one closes it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import MessagesEmojiPicker from '~/components/account/MessagesEmojiPicker.vue'
import { usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'
import { EMOJI_GROUPS, STICKER_PACKS } from '~/utils/community/chatEmoji'
import { loadConnectionLogos } from '~/connections/logoAssets'

// The real popover portals its panel to <body> and only mounts it on open;
// rendering the trigger and the #content slot inline keeps every assertion on
// the wrapper. The panel's own open/close is still observed through the model.
const stubs = {
  UPopover: {
    props: ['content'],
    template: `<div><slot />
      <div class="panel" :data-side="content?.side" :data-align="content?.align"><slot name="content" /></div>
    </div>`
  }
}

const recentState = () => usePersistedJsonState<string[]>('nexow-dm-emoji-recent', () => [])

function mount(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  return mountSuspended(MessagesEmojiPicker, {
    props: { open: true, ...props },
    slots: { default: '<button class="trigger">open</button>' },
    global: { stubs }
  }) as Promise<VueWrapper>
}

/** The category rail buttons, in render order (not the stickers-view toggle). */
function railLabels(wrapper: VueWrapper): string[] {
  return wrapper
    .findAll('.panel button[aria-pressed]')
    .map((b) => b.attributes('aria-label') ?? '')
    .filter((label) => label && label !== 'Stickers & GIFs')
}

function railButton(wrapper: VueWrapper, label: string) {
  return wrapper.find(`.panel button[aria-label="${label}"]`)
}

/** The emoji currently in the grid (sticker buttons carry a sentence label). */
function gridEmojis(wrapper: VueWrapper): string[] {
  return wrapper
    .findAll('.panel button:not([aria-pressed])')
    .map((b) => b.attributes('aria-label') ?? '')
    .filter((label) => label && !label.startsWith('Send sticker') && !label.includes(' '))
}

/** The Connections grid — its tiles are titled with the venue's name. */
function logoTiles(wrapper: VueWrapper): string[] {
  return wrapper.findAll('.panel button[title]').map((b) => b.attributes('title') ?? '')
}

function logoButton(wrapper: VueWrapper, label: string) {
  return wrapper.find(`.panel button[aria-label="${label}"]`)
}

function searchInput(wrapper: VueWrapper) {
  return wrapper.find('.panel input')
}

beforeEach(() => {
  recentState().value = []
  vi.stubGlobal('$fetch', vi.fn().mockResolvedValue({ next: null, results: [] }))
})

describe('AccountMessagesEmojiPicker', () => {
  it('renders the caller own trigger and one rail tab per catalogue group', async () => {
    const wrapper = await mount()
    expect(wrapper.find('button.trigger').exists()).toBe(true)
    // No recents yet, so the rail is the emoji groups plus Connections.
    // Stickers live behind the animated button after search.
    expect(railLabels(wrapper)).toEqual([
      'Smileys', 'Gestures', 'People', 'Hearts', 'Animals', 'Nature',
      'Food & drink', 'Activity', 'Games', 'Travel & places', 'Weather',
      'Clothing', 'Music', 'Objects', 'Markets', 'Symbols', 'Flags',
      'Connections'
    ])
    expect(wrapper.find('.panel button[aria-label="Stickers & GIFs"]').exists()).toBe(true)
    expect(railLabels(wrapper)).not.toContain('Recent')
  })

  it('opens on the first category and swaps the grid when another is chosen', async () => {
    const wrapper = await mount()
    expect(railButton(wrapper, 'Smileys').attributes('aria-pressed')).toBe('true')
    expect(gridEmojis(wrapper)).toEqual(EMOJI_GROUPS[0]!.emojis)

    await railButton(wrapper, 'Hearts').trigger('click')
    expect(railButton(wrapper, 'Hearts').attributes('aria-pressed')).toBe('true')
    expect(railButton(wrapper, 'Smileys').attributes('aria-pressed')).toBe('false')
    expect(gridEmojis(wrapper)).toEqual(EMOJI_GROUPS.find((g) => g.id === 'hearts')!.emojis)

    await railButton(wrapper, 'Flags').trigger('click')
    expect(gridEmojis(wrapper)).toEqual(EMOJI_GROUPS.find((g) => g.id === 'flags')!.emojis)
    expect(gridEmojis(wrapper)).toContain('🇪🇸')
  })

  it('emits a picked emoji and leaves the panel open for the next one', async () => {
    const wrapper = await mount()
    await wrapper.find('.panel button[aria-label="😀"]').trigger('click')

    expect(wrapper.emitted('select')).toEqual([['😀', 'emoji']])
    // Closing here would make picking a second emoji a two-click job.
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('remembers what was picked, newest first and without duplicates', async () => {
    const first = await mount()
    await first.find('.panel button[aria-label="😀"]').trigger('click')
    await first.find('.panel button[aria-label="😃"]').trigger('click')
    expect(recentState().value).toEqual(['😃', '😀'])

    // Re-picking an old one moves it to the front rather than adding it twice.
    await first.find('.panel button[aria-label="😀"]').trigger('click')
    expect(recentState().value).toEqual(['😀', '😃'])

    // The next open leads with Recent, holding what the last one left.
    const next = await mount()
    expect(railLabels(next)[0]).toBe('Recent')
    await railButton(next, 'Recent').trigger('click')
    expect(gridEmojis(next)).toEqual(['😀', '😃'])
  })

  it('caps the remembered list so the tab stays a shortlist', async () => {
    recentState().value = EMOJI_GROUPS[0]!.emojis.slice(0, 24)
    const oldest = recentState().value[23]!
    const wrapper = await mount()

    await railButton(wrapper, 'Markets').trigger('click')
    await wrapper.find('.panel button[aria-label="📈"]').trigger('click')

    expect(recentState().value).toHaveLength(24)
    expect(recentState().value[0]).toBe('📈')
    expect(recentState().value).not.toContain(oldest)
  })

  it('falls back to the first category when the active tab stops existing', async () => {
    recentState().value = ['😀']
    const wrapper = await mount()
    await railButton(wrapper, 'Recent').trigger('click')
    expect(gridEmojis(wrapper)).toEqual(['😀'])

    // Recents cleared elsewhere (another device, a reset): the panel must not
    // render an empty grid for a tab that is gone.
    recentState().value = []
    await wrapper.vm.$nextTick()
    expect(railLabels(wrapper)).not.toContain('Recent')
    expect(railButton(wrapper, 'Smileys').attributes('aria-pressed')).toBe('true')
    expect(gridEmojis(wrapper)).toEqual(EMOJI_GROUPS[0]!.emojis)
  })

  it('sends a sticker straight away and closes, and never remembers it as an emoji', async () => {
    const wrapper = await mount()
    await railButton(wrapper, 'Stickers & GIFs').trigger('click')
    await railButton(wrapper, 'Normal stickers').trigger('click')

    // Packs are labelled so the grid reads as a catalogue, not a wall.
    for (const pack of ['Reactions', 'Markets', 'Vibes', 'Love']) {
      expect(wrapper.find('.panel').text()).toContain(pack)
    }

    const sticker = STICKER_PACKS[0]!.stickers[0]!
    await wrapper.find(`.panel button[aria-label="Send sticker ${sticker}"]`).trigger('click')

    expect(wrapper.emitted('select')).toEqual([[sticker, 'sticker']])
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    expect(recentState().value).toEqual([])
  })

  it('offers no stickers or GIFs to the reaction bar — you react with an emoji', async () => {
    const wrapper = await mount({ stickers: false })
    expect(wrapper.find('.panel button[aria-label="Stickers & GIFs"]').exists()).toBe(false)
    expect(railLabels(wrapper)).not.toContain('Stickers')
    expect(railLabels(wrapper)).not.toContain('GIFs')
    expect(railLabels(wrapper)).not.toContain('Memes')
    expect(wrapper.find('.panel').text()).not.toContain('Reactions')
    expect(gridEmojis(wrapper)).toEqual(EMOJI_GROUPS[0]!.emojis)
  })

  it('opens the stickers view with animated, GIF, meme, and normal tabs', async () => {
    const wrapper = await mount()
    await railButton(wrapper, 'Stickers & GIFs').trigger('click')
    expect(railLabels(wrapper)).toEqual([
      'Animated stickers', 'GIFs', 'Memes', 'Normal stickers'
    ])
  })

  it('loads KLIPY GIFs on the GIFs tab and sends one as media', async () => {
    const fetch = vi.fn().mockResolvedValue({
      next: null,
      results: [{ id: 'g1', previewUrl: 'https://t.test/p.gif', fullUrl: 'https://t.test/f.gif', width: 120, height: 90 }]
    })
    vi.stubGlobal('$fetch', fetch)
    const wrapper = await mount()
    await railButton(wrapper, 'Stickers & GIFs').trigger('click')
    await railButton(wrapper, 'GIFs').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('.panel button[aria-label="Send GIF"]').exists()).toBe(true)
    })
    await wrapper.find('.panel button[aria-label="Send GIF"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['https://t.test/f.gif', 'gif', { width: 120, height: 90 }])
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('sends an animated sticker marked as one, so the thread paints it without a bubble', async () => {
    const fetch = vi.fn().mockResolvedValue({
      next: null,
      results: [{ id: 's1', previewUrl: 'https://t.test/sp.gif', fullUrl: 'https://t.test/s.gif', width: 100, height: 100 }]
    })
    vi.stubGlobal('$fetch', fetch)
    const wrapper = await mount()
    await railButton(wrapper, 'Stickers & GIFs').trigger('click')
    const send = '.panel button[aria-label="Send sticker Animated stickers"]'
    await vi.waitFor(() => {
      expect(wrapper.find(send).exists()).toBe(true)
    })
    expect(String(fetch.mock.calls[0]?.[0])).toContain('kind=sticker')
    await wrapper.find(send).trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual([
      'https://t.test/s.gif', 'gif', { width: 100, height: 100, sticker: true }
    ])
  })

  it('places the panel where the caller asked — the reaction bar hangs it elsewhere', async () => {
    const composer = await mount()
    expect(composer.find('.panel').attributes('data-side')).toBe('top')
    expect(composer.find('.panel').attributes('data-align')).toBe('start')

    const reactionBar = await mount({ stickers: false, side: 'top', align: 'end' })
    expect(reactionBar.find('.panel').attributes('data-align')).toBe('end')
  })

  it('searches the catalogue from the field at the top of the panel', async () => {
    const wrapper = await mount()
    expect(searchInput(wrapper).attributes('placeholder')).toBe('Search emoji…')

    await searchInput(wrapper).setValue('fire')
    expect(gridEmojis(wrapper)).toContain('🔥')
    expect(gridEmojis(wrapper)).not.toEqual(EMOJI_GROUPS[0]!.emojis)
    expect(wrapper.find('.panel').text()).not.toContain('No matching emoji.')
  })

  it('says so when the query hits nothing, and a rail tab clears it', async () => {
    const wrapper = await mount()
    await searchInput(wrapper).setValue('zzzz-not-an-emoji')
    expect(wrapper.find('.panel').text()).toContain('No matching emoji.')
    expect(gridEmojis(wrapper)).toEqual([])

    await railButton(wrapper, 'Hearts').trigger('click')
    expect(searchInput(wrapper).element).toHaveProperty('value', '')
    expect(gridEmojis(wrapper)).toEqual(EMOJI_GROUPS.find((g) => g.id === 'hearts')!.emojis)
  })

  it('lists every connection logo behind its own rail tab', async () => {
    const wrapper = await mount()
    await railButton(wrapper, 'Connections').trigger('click')

    // The venue list is fetched on the first open, not by mounting the picker.
    await vi.waitFor(() => {
      expect(logoButton(wrapper, 'Send the Binance logo').exists()).toBe(true)
    })
    const logos = await loadConnectionLogos()
    expect(logoTiles(wrapper)).toHaveLength(logos.length)
    expect(logoButton(wrapper, 'Send the Kraken logo').exists()).toBe(true)
  })

  it('sends the logo as a picture from a composer, and closes', async () => {
    const wrapper = await mount()
    await railButton(wrapper, 'Connections').trigger('click')
    await vi.waitFor(() => {
      expect(logoButton(wrapper, 'Send the Binance logo').exists()).toBe(true)
    })

    await logoButton(wrapper, 'Send the Binance logo').trigger('click')

    const binance = (await loadConnectionLogos()).find((l) => l.id === 'binance')!
    const [value, kind, meta] = wrapper.emitted('select')![0] as [string, string, unknown]
    expect(value.endsWith(binance.url)).toBe(true)
    expect(kind).toBe('gif')
    expect(meta).toEqual({ width: 128, height: 128 })
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    // A logo is art, not an emoji — it must not crowd out the recents shortlist.
    expect(recentState().value).toEqual([])
  })

  it('hands an icon surface the token instead — a hashed URL dies with the build', async () => {
    const wrapper = await mount({ stickers: false, logos: 'icon' })
    await railButton(wrapper, 'Connections').trigger('click')
    await vi.waitFor(() => {
      expect(logoButton(wrapper, 'Use the Binance logo').exists()).toBe(true)
    })

    await logoButton(wrapper, 'Use the Binance logo').trigger('click')

    const binance = (await loadConnectionLogos()).find((l) => l.id === 'binance')!
    expect(binance.token).toBe('logo:binance/binance-icon.png')
    expect(wrapper.emitted('select')).toEqual([[binance.token, 'logo']])
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('offers no logos to the reaction bar — you react with an emoji', async () => {
    const wrapper = await mount({ stickers: false })
    expect(railLabels(wrapper)).not.toContain('Connections')
  })

  it('searches connections with the same field, by name or by id', async () => {
    const wrapper = await mount()
    await railButton(wrapper, 'Connections').trigger('click')
    await vi.waitFor(() => {
      expect(logoButton(wrapper, 'Send the Binance logo').exists()).toBe(true)
    })
    expect(searchInput(wrapper).attributes('placeholder')).toBe('Search connections…')

    await searchInput(wrapper).setValue('binance')
    expect(logoTiles(wrapper)).toEqual(['Binance'])
    // The emoji catalogue must not answer over the grid the tab is showing.
    expect(wrapper.find('.panel').text()).not.toContain('No matching emoji.')

    // An id the name never spells — the picker is the only place you look a
    // venue up, so it answers to what the catalogue calls it too.
    await searchInput(wrapper).setValue('al_jazeera')
    expect(logoTiles(wrapper)).toEqual(['Al Jazeera'])

    await searchInput(wrapper).setValue('zzzz-not-a-venue')
    expect(logoTiles(wrapper)).toEqual([])
    expect(wrapper.find('.panel').text()).toContain('No matching connection.')
  })
})
