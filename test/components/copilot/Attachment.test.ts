// One Copilot attachment, rendered two ways so the composer and the sent message
// stay visually in sync: a compact removable chip while staged, and a card once
// sent.
//
// The card's data preview is collapsed by default and that is deliberate — a
// pasted CSV can be thousands of lines, and expanding it by default would bury
// the conversation it was attached to.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import Attachment from '~/components/copilot/Attachment.vue'
import type { CopilotAttachment } from '~/composables/copilot/useCopilot'

const image = (over: Partial<CopilotAttachment> = {}): CopilotAttachment =>
  ({ kind: 'image', name: 'chart.png', url: 'data:image/png;base64,AAA', size: 2048, ...over }) as CopilotAttachment

const data = (over: Partial<CopilotAttachment> = {}): CopilotAttachment =>
  ({ kind: 'data', name: 'rows.json', text: '[{"a":1}]', size: 512, ...over }) as CopilotAttachment

const mount = (props: {
  attachment: CopilotAttachment
  variant?: 'card' | 'chip'
  removable?: boolean
}) => mountSuspended(Attachment, { props, global: { stubs: { CodeBlock: true } } })

const codeBlock = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'CodeBlock' })

describe('CopilotAttachment', () => {
  describe('the composer chip', () => {
    it('thumbnails an image', async () => {
      const wrapper = await mount({ attachment: image(), variant: 'chip' })

      expect(wrapper.find('img').attributes('src')).toBe('data:image/png;base64,AAA')
      expect(wrapper.text()).toContain('chart.png')
    })

    // A data attachment has no picture; the braces mark says what it is.
    it('marks a data attachment with an icon instead', async () => {
      const wrapper = await mount({ attachment: data(), variant: 'chip' })

      expect(wrapper.find('img').exists()).toBe(false)
      expect(wrapper.find('[name="i-lucide-braces"]').exists()).toBe(true)
    })

    // Staged attachments are removable; the same chip inside a sent message is
    // not, because the message has already gone.
    it('offers removal only when the caller allows it', async () => {
      const fixed = await mount({ attachment: image(), variant: 'chip' })
      expect(fixed.find('button[aria-label="Remove attachment"]').exists()).toBe(false)

      const staged = await mount({ attachment: image(), variant: 'chip', removable: true })
      await staged.find('button[aria-label="Remove attachment"]').trigger('click')
      expect(staged.emitted('remove')).toHaveLength(1)
    })

    // The chip lives in a toolbar row; a long filename must not push it apart.
    it('truncates a long name rather than growing', async () => {
      const wrapper = await mount({
        attachment: image({ name: 'a-really-long-screenshot-filename.png' }),
        variant: 'chip'
      })

      expect(wrapper.find('.truncate').exists()).toBe(true)
    })

    // The chip is a compact tag — no size, no preview toggle.
    it('carries none of the card trimmings', async () => {
      const wrapper = await mount({ attachment: data(), variant: 'chip' })

      expect(wrapper.text()).not.toContain('512')
      expect(wrapper.find('button[aria-label="Toggle preview"]').exists()).toBe(false)
    })
  })

  describe('the message card', () => {
    it('is the default shape', async () => {
      const wrapper = await mount({ attachment: image() })

      expect(wrapper.find('.rounded-lg').exists()).toBe(true)
    })

    // Whole, not cropped: the card is where you actually look at the screenshot.
    it('shows an image in full', async () => {
      const wrapper = await mount({ attachment: image() })

      expect(wrapper.find('img').classes()).toContain('object-contain')
    })

    it('names the attachment and its size', async () => {
      const wrapper = await mount({ attachment: image({ size: 2048 }) })

      expect(wrapper.text()).toContain('chart.png')
      expect(wrapper.text()).toContain('2.0 KB')
    })

    describe('the size label', () => {
      it.each([
        [512, '512 B'],
        // Under 10 of a scaled unit keeps a decimal — 2 KB and 2.4 KB are a
        // meaningful difference at that size; past 10 it is noise.
        [2048, '2.0 KB'],
        [1536, '1.5 KB'],
        [1024 * 1024, '1.0 MB'],
        [1024 * 1024 * 2.5, '2.5 MB'],
        [1024 * 1024 * 20, '20 MB']
      ])('renders %i bytes as %s', async (size, expected) => {
        const wrapper = await mount({ attachment: image({ size }) })

        expect(wrapper.text()).toContain(expected)
      })

      // An unknown size renders nothing rather than "0 B", which reads as an
      // empty file.
      it.each([undefined, 0])('shows nothing for a size of %s', async (size) => {
        const wrapper = await mount({ attachment: image({ size }) })

        expect(wrapper.text()).not.toContain('B')
      })
    })

    describe('the data preview', () => {
      // A pasted CSV can be thousands of lines; open by default it would bury
      // the conversation.
      it('starts collapsed and expands on request', async () => {
        const wrapper = await mount({ attachment: data() })
        expect(codeBlock(wrapper).exists()).toBe(false)

        await wrapper.find('button[aria-label="Toggle preview"]').trigger('click')
        expect(codeBlock(wrapper).props('code')).toBe('[{"a":1}]')
      })

      it('collapses again', async () => {
        const wrapper = await mount({ attachment: data() })
        const toggle = () => wrapper.find('button[aria-label="Toggle preview"]')

        await toggle().trigger('click')
        await toggle().trigger('click')
        expect(codeBlock(wrapper).exists()).toBe(false)
      })

      it('points the chevron at what the click will do', async () => {
        const wrapper = await mount({ attachment: data() })
        expect(wrapper.find('[name="i-lucide-chevron-down"]').exists()).toBe(true)

        await wrapper.find('button[aria-label="Toggle preview"]').trigger('click')
        expect(wrapper.find('[name="i-lucide-chevron-up"]').exists()).toBe(true)
      })

      it('highlights the preview in the language it guessed', async () => {
        const wrapper = await mount({ attachment: data() })
        await wrapper.find('button[aria-label="Toggle preview"]').trigger('click')

        expect(codeBlock(wrapper).props('language')).toBeTruthy()
      })

      // An image has nothing to expand, and a data attachment whose text never
      // arrived would expand to an empty box.
      it('offers no toggle when there is nothing to preview', async () => {
        const forImage = await mount({ attachment: image() })
        expect(forImage.find('button[aria-label="Toggle preview"]').exists()).toBe(false)

        const textless = await mount({ attachment: data({ text: '' }) })
        expect(textless.find('button[aria-label="Toggle preview"]').exists()).toBe(false)
      })
    })
  })
})
