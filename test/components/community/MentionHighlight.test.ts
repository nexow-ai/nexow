// CommunityMentionHighlight — the mirror laid over a draft field so its
// @mentions read in the accent style while typing. Guards: the field itself is
// untouched until there is a tag (a plain draft renders natively), the mirror
// paints the WHOLE text with only the tags styled, it follows typing (input
// events, IME) and programmatic edits, and it never steals input from the field.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, ref } from 'vue'
import MentionHighlight from '~/components/community/MentionHighlight.vue'

const flush = async () => {
  await nextTick()
  await nextTick()
  await nextTick()
}

function host(initial: string, tag: 'textarea' | 'input' = 'textarea') {
  const text = ref(initial)
  const Host = defineComponent({
    setup: () => () =>
      h(MentionHighlight, { value: text.value }, {
        default: () =>
          h(tag, {
            value: text.value,
            onInput: (e: Event) => { text.value = (e.target as HTMLTextAreaElement).value }
          })
      })
  })
  return { text, Host }
}

describe('CommunityMentionHighlight', () => {
  it('stays out of the way while the draft has no tag', async () => {
    const { Host } = host('just words')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    await flush()
    expect(wrapper.find('[data-testid="mention-highlight"]').exists()).toBe(false)
    expect(wrapper.find('textarea').classes()).not.toContain('mention-highlight-field')
  })

  it('mirrors the full text and styles only the tags', async () => {
    const { Host } = host('hi @ada and #nexow\n')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    await flush()
    const mirror = wrapper.find('[data-testid="mention-highlight"]')
    expect(mirror.exists()).toBe(true)
    expect(mirror.attributes('aria-hidden')).toBe('true')
    // Whole draft, trailing newline kept (plus the zero-width trailer that holds its line).
    expect(mirror.element.textContent).toBe('hi @ada and #nexow\n\u200b')
    expect(mirror.find('.mention-highlight-mention').text()).toBe('@ada')
    expect(mirror.find('.mention-highlight-hashtag').text()).toBe('#nexow')
    expect(wrapper.find('textarea').classes()).toContain('mention-highlight-field')
  })

  it('follows typing in the field', async () => {
    const { Host } = host('hello')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    await flush()
    const field = wrapper.find('textarea')
    await field.setValue('hello @gr')
    await flush()
    expect(wrapper.find('.mention-highlight-mention').text()).toBe('@gr')
    await field.setValue('hello')
    await flush()
    expect(wrapper.find('[data-testid="mention-highlight"]').exists()).toBe(false)
    expect(field.classes()).not.toContain('mention-highlight-field')
  })

  it('mirrors IME composition text before v-model sees it', async () => {
    const { Host, text } = host('')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    const el = wrapper.find('textarea').element as HTMLTextAreaElement
    el.value = '@すず'
    el.dispatchEvent(new Event('compositionupdate'))
    await flush()
    expect(text.value).toBe('')
    expect(wrapper.find('.mention-highlight-mention').text()).toBe('@すず')
  })

  it('resyncs on a programmatic edit (a picked mention)', async () => {
    const { Host, text } = host('ping @ad')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    await flush()
    text.value = 'ping @ada_lovelace '
    await flush()
    expect(wrapper.find('.mention-highlight-mention').text()).toBe('@ada_lovelace')
  })

  it('works over a single-line input too', async () => {
    const { Host } = host('reply @bo', 'input')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    await flush()
    const mirror = wrapper.find('[data-testid="mention-highlight"]')
    expect(mirror.exists()).toBe(true)
    expect(mirror.attributes('style')).toContain('white-space: pre')
    expect(wrapper.find('input').classes()).toContain('mention-highlight-field')
  })

  it('copies the field box so glyphs land where the caret is', async () => {
    const { Host } = host('@ada')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    const el = wrapper.find('textarea').element as HTMLTextAreaElement
    el.style.padding = '10px 12px'
    el.style.fontSize = '14px'
    el.style.lineHeight = '24px'
    el.dispatchEvent(new Event('input'))
    await flush()
    const style = (wrapper.find('[data-testid="mention-highlight"]').element as HTMLElement).style
    expect(style.paddingLeft).toBe('12px')
    expect(style.paddingTop).toBe('10px')
    expect(style.fontSize).toBe('14px')
    expect(style.lineHeight).toBe('24px')
    expect(style.whiteSpace).toBe('pre-wrap')
  })

  it('hides itself while the owner hides the field text (vanish)', async () => {
    const { Host } = host('bye @ada')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    await flush()
    const el = wrapper.find('textarea').element as HTMLTextAreaElement
    el.style.color = 'transparent'
    el.dispatchEvent(new Event('input'))
    await flush()
    expect(wrapper.find('[data-testid="mention-highlight"]').exists()).toBe(false)
  })

  it('drops its class from the field on unmount', async () => {
    const { Host } = host('@ada')
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    await flush()
    const el = wrapper.find('textarea').element
    expect(el.classList.contains('mention-highlight-field')).toBe(true)
    wrapper.unmount()
    expect(el.classList.contains('mention-highlight-field')).toBe(false)
  })
})
