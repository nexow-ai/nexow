// The fullscreen media viewer. It is teleported to <body> and therefore sits
// OUTSIDE the post modal in the DOM, which is the source of every subtlety here:
//
//   * Every press inside it is an "outside press" to the modal underneath, whose
//     dismissable layer listens on the document. Unstopped, a backdrop click closed
//     BOTH layers and dropped the user on the page instead of back on the post.
//   * The same applies to Escape — one press must close one layer.
//   * Host modals read the depth counter to suspend their own dismissal while a
//     lightbox is up, so mount/unmount must balance it exactly.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MediaLightbox from '~/components/community/MediaLightbox.vue'
import type { ProfileFeedMedia } from '~/types/profileFeed'

const media = (n: number, type: 'image' | 'video' = 'image'): ProfileFeedMedia[] =>
  Array.from({ length: n }, (_, i) => ({ url: `https://cdn/${i}.png`, media_type: type }) as ProfileFeedMedia)

// Its listeners live on `window` and stop propagation, so a lightbox left mounted
// by an earlier case would swallow the next case's keys. Track and tear down.
const mounted: { unmount: () => void }[] = []

async function mount(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(MediaLightbox, {
    props: { media: media(3), modelValue: 0, ...props },
    attachTo: document.body
  })
  mounted.push(wrapper)
  return wrapper
}

/** The teleported overlay, found in <body> rather than in the wrapper. */
const overlay = () => document.querySelector('[role="dialog"]')!
const button = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)

function press(key: string) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true }))
}

afterEach(() => {
  for (const wrapper of mounted.splice(0)) {
    try {
      wrapper.unmount()
    } catch {
      // Already unmounted by the case itself.
    }
  }
  document.body.innerHTML = ''
})

describe('MediaLightbox', () => {
  beforeEach(() => {
    useMediaLightboxDepth().value = 0
  })

  describe('what it shows', () => {
    it('renders the selected image whole rather than cropped', async () => {
      await mount({ modelValue: 1 })
      const img = document.querySelector('img')!

      expect(img.getAttribute('src')).toBe('https://cdn/1.png')
      expect(img.className).toContain('object-contain')
    })

    it('plays a video item instead of rendering it as an image', async () => {
      await mount({ media: media(1, 'video') })

      expect(document.querySelector('video')?.getAttribute('src')).toBe('https://cdn/0.png')
      expect(document.querySelector('img')).toBeNull()
    })

    it('pauses the previous video when changing media and the active one on close', async () => {
      const clips = media(2, 'video').map((item, index) => ({ ...item, id: `clip-${index}` }))
      const wrapper = await mount({ media: clips })
      const first = document.querySelector('video')!
      const firstPause = vi.spyOn(first, 'pause')
      await wrapper.setProps({ modelValue: 1 })
      expect(firstPause).toHaveBeenCalled()
      expect(document.querySelectorAll('video')).toHaveLength(1)
      expect(document.querySelector('video')).not.toBe(first)
      const lastPause = vi.spyOn(document.querySelector('video')!, 'pause')
      wrapper.unmount()
      expect(lastPause).toHaveBeenCalled()
    })

    it('counts the position within the post\'s media', async () => {
      await mount({ modelValue: 1 })

      expect(overlay().textContent).toContain('2 / 3')
    })

    // One photo has nowhere to step to; arrows and a "1 / 1" counter would be
    // dead chrome.
    it('hides the arrows and counter for a single item', async () => {
      await mount({ media: media(1) })

      expect(button('Previous media')).toBeNull()
      expect(button('Next media')).toBeNull()
      expect(overlay().textContent).not.toContain('1 / 1')
    })

    // An index past the end (media edited under the viewer) must render an empty
    // overlay rather than throw.
    it('survives an out-of-range index', async () => {
      await mount({ modelValue: 9 })

      expect(document.querySelector('img')).toBeNull()
      expect(document.querySelector('video')).toBeNull()
    })
  })

  describe('stepping', () => {
    it('advances and goes back', async () => {
      const wrapper = await mount({ modelValue: 1 })

      button('Next media')!.click()
      expect(wrapper.emitted('update:modelValue')).toEqual([[2]])

      button('Previous media')!.click()
      expect(wrapper.emitted('update:modelValue')).toEqual([[2], [0]])
    })

    // Wrapping keeps a long press on → usable without dead-ending at the last item.
    it('wraps around both ends', async () => {
      const last = await mount({ modelValue: 2 })
      button('Next media')!.click()
      expect(last.emitted('update:modelValue')).toEqual([[0]])

      document.body.innerHTML = ''
      const first = await mount({ modelValue: 0 })
      button('Previous media')!.click()
      expect(first.emitted('update:modelValue')).toEqual([[2]])
    })

    it('steps with the arrow keys', async () => {
      const wrapper = await mount({ modelValue: 0 })

      press('ArrowRight')
      press('ArrowLeft')
      expect(wrapper.emitted('update:modelValue')).toEqual([[1], [2]])
    })

    // With one item the arrow keys belong to whatever is underneath.
    it('leaves the arrow keys alone for a single item', async () => {
      const wrapper = await mount({ media: media(1) })

      press('ArrowRight')
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    })
  })

  describe('closing', () => {
    it('closes on the backdrop', async () => {
      const wrapper = await mount()
      overlay().dispatchEvent(new MouseEvent('click', { bubbles: true }))

      expect(wrapper.emitted('close')).toHaveLength(1)
    })

    // Clicking the photo itself is how you pause a video or just look — it must
    // not dismiss the viewer.
    it('does not close when the media itself is clicked', async () => {
      const wrapper = await mount()
      document.querySelector('img')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      expect(wrapper.emitted('close')).toBeUndefined()
    })

    it('closes on the X', async () => {
      const wrapper = await mount()
      button('Close')!.click()

      expect(wrapper.emitted('close')).toHaveLength(1)
    })

    it('closes on Escape', async () => {
      const wrapper = await mount()
      press('Escape')

      expect(wrapper.emitted('close')).toHaveLength(1)
    })

    // Escape has to be consumed here or the post modal's own handler fires from
    // the same press and both layers vanish.
    it('consumes the Escape press so the layer underneath keeps it', async () => {
      await mount()
      const later = vi.fn()
      window.addEventListener('keydown', later)

      const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true })
      window.dispatchEvent(e)

      expect(later).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(true)
      window.removeEventListener('keydown', later)
    })

    // The modal underneath dismisses on a document-level pointerdown; every press
    // in the teleported lightbox looks "outside" to it.
    it('stops pointerdown from reaching the layers below', async () => {
      await mount()
      const below = vi.fn()
      window.addEventListener('pointerdown', below)

      window.dispatchEvent(new Event('pointerdown', { bubbles: true }))

      expect(below).not.toHaveBeenCalled()
      window.removeEventListener('pointerdown', below)
    })
  })

  describe('the host gate', () => {
    it('raises the depth while it is up and lowers it on close', async () => {
      const depth = useMediaLightboxDepth()
      const wrapper = await mount()
      expect(depth.value).toBe(1)

      wrapper.unmount()
      expect(depth.value).toBe(0)
    })

    // Two viewers on top of each other (a post inside a post) must not leave the
    // host permanently gated.
    it('nests without leaving the gate stuck open', async () => {
      const depth = useMediaLightboxDepth()
      const a = await mount()
      const b = await mount()
      expect(depth.value).toBe(2)

      b.unmount()
      expect(depth.value).toBe(1)
      a.unmount()
      expect(depth.value).toBe(0)
    })

    it('never drives the depth negative', async () => {
      const depth = useMediaLightboxDepth()
      const wrapper = await mount()
      depth.value = 0

      wrapper.unmount()
      expect(depth.value).toBe(0)
    })

    // A closed lightbox must not keep swallowing the app's keys.
    it('stops listening once unmounted', async () => {
      const wrapper = await mount()
      wrapper.unmount()

      const later = vi.fn()
      window.addEventListener('keydown', later)
      press('Escape')

      expect(later).toHaveBeenCalled()
      window.removeEventListener('keydown', later)
    })
  })

  it('announces itself as a modal dialog', async () => {
    await mount()

    expect(overlay().getAttribute('aria-modal')).toBe('true')
    expect(overlay().getAttribute('aria-label')).toBe('Media viewer')
  })

  // An open Reka modal locks <body> with pointer-events:none, and this teleports
  // INTO body — without the override every click passes straight through.
  it('re-enables pointer events over the body lock', async () => {
    await mount()

    expect(overlay().className).toContain('pointer-events-auto')
  })
})
