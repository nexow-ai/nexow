// CommunityWidgetTryStage: a shared widget, run full window. What matters is the
// shape around the widget — the host's actions in the top bar, a drawer that only
// slides out when asked (or when the visitor arrived from a comment), Escape that
// folds the drawer before closing, and a locked listing that never mounts a sandbox.

import { describe, it, expect, afterEach } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import WidgetTryStage from '~/components/community/WidgetTryStage.vue'
import type { WidgetArtifact } from '~/types/profileFeed'

enableAutoUnmount(afterEach)

const ARTIFACT = { title: 'World Clock', code: 'export default {}' } as unknown as WidgetArtifact

const stubs = {
  CommunityWidgetPreview: defineComponent({ name: 'CommunityWidgetPreview', setup: () => () => h('div', { 'data-testid': 'preview' }) }),
  CommunityComments: defineComponent({ name: 'CommunityComments', setup: () => () => h('div', { 'data-testid': 'comments' }) })
}

async function mount(props: Record<string, unknown> = {}, slots: Record<string, () => unknown> = {}) {
  const wrapper = await mountSuspended(WidgetTryStage, {
    props: { open: true, title: 'World Clock', artifact: ARTIFACT, previewId: 'p1', authorName: 'Zwick', ...props },
    slots: {
      actions: () => h('button', { 'data-testid': 'host-action' }, 'Add'),
      details: () => h('p', { 'data-testid': 'host-details' }, 'About'),
      ...slots
    },
    global: { stubs },
    attachTo: document.body
  })
  await nextTick()
  return wrapper
}

const q = (sel: string) => document.body.querySelector(sel) as HTMLElement | null
const drawerShown = () => {
  const el = q('[data-testid="try-stage-drawer"]')
  return !!el && el.style.display !== 'none'
}

describe('CommunityWidgetTryStage', () => {
  it('gives the widget the window, with the host actions in the top bar', async () => {
    await mount()
    expect(q('[data-testid="widget-try-stage"]')).not.toBeNull()
    expect(q('[data-testid="preview"]')).not.toBeNull()
    expect(q('[data-testid="host-action"]')).not.toBeNull()
    expect(q('[data-testid="widget-try-stage"]')!.textContent).toContain('Zwick')
    // The drawer waits to be asked.
    expect(drawerShown()).toBe(false)
  })

  it('slides the details out, then the comments, and folds on a second press', async () => {
    await mount({ postId: 'post-1', commentCount: 3 })
    q('[data-testid="try-stage-details"]')!.click()
    await nextTick()
    expect(drawerShown()).toBe(true)
    expect(q('[data-testid="host-details"]')).not.toBeNull()

    q('[data-testid="try-stage-comments"]')!.click()
    await nextTick()
    expect(q('[data-testid="comments"]')).not.toBeNull()

    q('[data-testid="try-stage-comments"]')!.click()
    await nextTick()
    expect(drawerShown()).toBe(false)
  })

  it('opens on the comments when the visitor came from one', async () => {
    await mount({ postId: 'post-1', initialTab: 'comments' })
    expect(drawerShown()).toBe(true)
    expect(q('[data-testid="comments"]')).not.toBeNull()
  })

  it('offers no comments toggle without a backing post', async () => {
    await mount({ postId: null })
    expect(q('[data-testid="try-stage-comments"]')).toBeNull()
  })

  it('folds the drawer on Escape before closing the stage', async () => {
    const wrapper = await mount({ postId: 'post-1', initialTab: 'comments' })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(drawerShown()).toBe(false)
    expect(wrapper.emitted('update:open')).toBeUndefined()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('stays open on Escape while not dismissible', async () => {
    const wrapper = await mount({ dismissible: false })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('never mounts a sandbox for a locked listing', async () => {
    await mount({ locked: true }, { locked: () => h('p', { 'data-testid': 'pitch' }, 'Buy') })
    expect(q('[data-testid="preview"]')).toBeNull()
    expect(q('[data-testid="pitch"]')).not.toBeNull()
    expect(q('[data-testid="try-stage-frame"]')).toBeNull()
  })

  it('frames the widget as a phone on request', async () => {
    await mount()
    const phone = document.body.querySelector('[data-testid="try-stage-frame"] button[aria-pressed="false"]') as HTMLElement
    phone.click()
    await nextTick()
    expect(q('.try-stage--phone')).not.toBeNull()
  })
})
