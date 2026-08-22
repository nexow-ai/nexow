// The app's brand mark. It is two masked spans — a black one that hides in dark
// mode and a white one that appears there — so the mark flips with the theme
// without a second render. What is worth pinning down is the sizing contract: the
// preset ladder (sm/md/lg) and the `sizeClass` escape hatch, which exists because a
// fallthrough `class` lands on the WRAPPER and would never reach the masked spans.
//
// happy-dom drops the mask-* declarations from the style attribute (it does not
// implement them), so the mask URLs themselves are not assertable here; everything
// else about the component is.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import NexowMarkIcon from '~/components/ui/NexowMarkIcon.vue'

describe('NexowMarkIcon', () => {
  it('renders one mark per theme, only one of which is ever visible', async () => {
    const wrapper = await mountSuspended(NexowMarkIcon)
    const spans = wrapper.findAll('span > span')
    expect(spans).toHaveLength(2)

    const [light, dark] = spans
    // Light: painted black, hidden once the dark class is on the root.
    expect(light!.classes()).toEqual(expect.arrayContaining(['inline-block', 'bg-black', 'dark:hidden']))
    // Dark: painted white, hidden until then.
    expect(dark!.classes()).toEqual(expect.arrayContaining(['hidden', 'bg-white', 'dark:inline-block']))

    // Both are decoration — the label next to the mark is what gets announced.
    expect(light!.attributes('aria-hidden')).toBe('true')
    expect(dark!.attributes('aria-hidden')).toBe('true')
  })

  it('defaults to the small preset', async () => {
    const wrapper = await mountSuspended(NexowMarkIcon)
    for (const span of wrapper.findAll('span > span')) {
      expect(span.classes()).toContain('size-4')
    }
  })

  it('walks the preset ladder', async () => {
    const md = await mountSuspended(NexowMarkIcon, { props: { size: 'md' as const } })
    expect(md.findAll('span > span')[0]!.classes()).toContain('size-5')

    const lg = await mountSuspended(NexowMarkIcon, { props: { size: 'lg' as const } })
    expect(lg.findAll('span > span')[0]!.classes()).toContain('size-10')
  })

  it('lets a host on its own scale replace the preset on the masked spans', async () => {
    const wrapper = await mountSuspended(NexowMarkIcon, {
      props: { size: 'lg' as const, sizeClass: 'size-7' }
    })
    for (const span of wrapper.findAll('span > span')) {
      expect(span.classes()).toContain('size-7')
      // The preset it replaced must not survive alongside it.
      expect(span.classes()).not.toContain('size-10')
    }
  })

  it('never shrinks or mis-aligns inside a flex row', async () => {
    const wrapper = await mountSuspended(NexowMarkIcon)
    expect(wrapper.classes()).toEqual(
      expect.arrayContaining(['inline-flex', 'shrink-0', 'items-center', 'justify-center', 'leading-none'])
    )
  })
})
