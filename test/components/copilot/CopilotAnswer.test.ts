// A Copilot reply. Thin — it hands the text to the shared markdown renderer — but
// the normalisation it applies first is load-bearing, because a streamed answer
// arrives in fragments and the model's own formatting habits leave artefacts that
// only show up mid-stream: a bare "-" that is the start of a list item whose text
// has not arrived yet renders as an empty bullet, and run-together blank lines
// open gaps the size of a paragraph.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotAnswer from '~/components/copilot/CopilotAnswer.vue'

const mount = (props: { text: string, active?: boolean }) =>
  mountSuspended(CopilotAnswer, {
    props,
    global: { stubs: { CodeMarkdownBody: true } }
  })

const body = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'CodeMarkdownBody' })

describe('CopilotAnswer', () => {
  it('renders the reply through the shared markdown body', async () => {
    const wrapper = await mount({ text: 'Here is **why**.' })

    expect(body(wrapper).props('source')).toBe('Here is **why**.')
  })

  // The caret is the "still typing" tell; it belongs to the renderer, so it has
  // to be forwarded rather than reimplemented.
  it('passes the streaming flag through', async () => {
    const streaming = await mount({ text: 'Thinking', active: true })
    expect(streaming.props('active')).toBe(true)
    expect(body(streaming).props('active')).toBe(true)

    const settled = await mount({ text: 'Done' })
    expect(body(settled).props('active')).toBeFalsy()
  })

  describe('normalising a streamed reply', () => {
    // Mid-stream, a list item's dash arrives before its text — rendered as-is
    // that is an empty bullet that then jumps when the words land.
    it('drops a bullet that has no text yet', async () => {
      const wrapper = await mount({ text: 'Steps:\n\n-\n\n- Open the panel' })

      expect(body(wrapper).props('source')).not.toMatch(/^-$/m)
      expect(body(wrapper).props('source')).toContain('- Open the panel')
    })

    // Three or more newlines render as a paragraph-sized hole.
    it('collapses a run of blank lines to one', async () => {
      const wrapper = await mount({ text: 'One\n\n\n\n\nTwo' })

      expect(body(wrapper).props('source')).toBe('One\n\nTwo')
    })

    // A single blank line is a real paragraph break and must survive.
    it('keeps an ordinary paragraph break', async () => {
      const wrapper = await mount({ text: 'One\n\nTwo' })

      expect(body(wrapper).props('source')).toBe('One\n\nTwo')
    })

    // Leading whitespace pushes the first line down; trailing whitespace leaves
    // the caret floating below the text.
    it('trims the ends', async () => {
      const wrapper = await mount({ text: '\n\n  Answer  \n\n' })

      expect(body(wrapper).props('source')).toBe('Answer')
    })

    it('leaves a reply that needs nothing alone', async () => {
      const source = '# Title\n\n- one\n- two\n\n```js\nconst a = 1\n```'
      const wrapper = await mount({ text: source })

      expect(body(wrapper).props('source')).toBe(source)
    })

    it('survives an empty reply', async () => {
      const wrapper = await mount({ text: '' })

      expect(body(wrapper).props('source')).toBe('')
    })
  })

  // Replies stream: the same component is re-fed a growing string.
  it('follows the text as it grows', async () => {
    const wrapper = await mount({ text: 'One', active: true })
    await wrapper.setProps({ text: 'One\n\n\nTwo' })

    expect(body(wrapper).props('source')).toBe('One\n\nTwo')
  })
})
