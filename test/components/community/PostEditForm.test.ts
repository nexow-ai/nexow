// CommunityPostEditForm: the inline editor shared by post cards and comment
// nodes. It owns no state — it renders the draft it is given, emits every
// keystroke back up, and offers exactly two ways out (Save / Cancel). The one
// thing it decides for itself is that neither exit is available mid-save.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PostEditForm from '~/components/community/PostEditForm.vue'

describe('CommunityPostEditForm', () => {
  it('renders the draft it is given in an editable textarea', async () => {
    const wrapper = await mountSuspended(PostEditForm, {
      props: { modelValue: 'the original body' }
    })
    const textarea = wrapper.find('textarea')
    expect(textarea.exists()).toBe(true)
    expect((textarea.element as HTMLTextAreaElement).value).toBe('the original body')
  })

  it('emits every edit back to the owner instead of keeping local state', async () => {
    const wrapper = await mountSuspended(PostEditForm, {
      props: { modelValue: 'before' }
    })
    await wrapper.find('textarea').setValue('after')
    // No local buffer: the keystroke leaves as an event, and what is rendered
    // keeps coming from the prop the parent controls.
    expect(wrapper.emitted('update:modelValue')).toEqual([['after']])
    await wrapper.setProps({ modelValue: 'parent decided' })
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('parent decided')
  })

  it('offers exactly two exits, and each emits its own intent', async () => {
    const wrapper = await mountSuspended(PostEditForm, {
      props: { modelValue: 'body' }
    })
    const buttons = wrapper.findAll('button')
    const cancel = buttons.find((b) => b.text().includes('Cancel'))
    const save = buttons.find((b) => b.text().includes('Save'))
    expect(cancel).toBeTruthy()
    expect(save).toBeTruthy()

    await cancel!.trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(wrapper.emitted('save')).toBeUndefined()

    await save!.trigger('click')
    expect(wrapper.emitted('save')).toHaveLength(1)
  })

  it('locks both exits while a save is in flight', async () => {
    const wrapper = await mountSuspended(PostEditForm, {
      props: { modelValue: 'body', saving: true }
    })
    const buttons = wrapper.findAll('button')
    expect(buttons.length).toBeGreaterThanOrEqual(2)
    for (const button of buttons) {
      expect((button.element as HTMLButtonElement).disabled).toBe(true)
    }

    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')
    expect(wrapper.emitted('cancel')).toBeUndefined()
    expect(wrapper.emitted('save')).toBeUndefined()
  })
})
