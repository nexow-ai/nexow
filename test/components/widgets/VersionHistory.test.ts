import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VersionHistory from '~/components/widgets/VersionHistory.vue'
import type { WidgetVersion } from '~/widgets/db'

function makeVersion(over: Partial<WidgetVersion> = {}): WidgetVersion {
  return {
    id: over.id ?? 'v1',
    prompt: over.prompt ?? 'a prompt',
    code: over.code ?? '',
    createdAt: over.createdAt ?? 1_700_000_000_000,
    parentId: over.parentId,
    usage: over.usage
  }
}

describe('VersionHistory', () => {
  it('renders a row per version showing its prompt', async () => {
    const history = [
      makeVersion({ id: 'v1', prompt: 'first prompt' }),
      makeVersion({ id: 'v2', prompt: 'second prompt' })
    ]
    const wrapper = await mountSuspended(VersionHistory, {
      props: { history, activeVersionId: 'v1' }
    })
    const rows = wrapper.findAll('button')
    expect(rows).toHaveLength(2)
    expect(wrapper.text()).toContain('first prompt')
    expect(wrapper.text()).toContain('second prompt')
  })

  it('emits restore with the clicked version id', async () => {
    const history = [
      makeVersion({ id: 'v1', prompt: 'first prompt' }),
      makeVersion({ id: 'v2', prompt: 'second prompt' })
    ]
    const wrapper = await mountSuspended(VersionHistory, {
      props: { history, activeVersionId: 'v1' }
    })
    const rows = wrapper.findAll('button')
    await rows[1]!.trigger('click')
    expect(wrapper.emitted('restore')?.[0]).toEqual(['v2'])
  })

  it('shows the token spend only on versions that carry usage', async () => {
    const history = [
      makeVersion({
        id: 'v1',
        prompt: 'generated',
        usage: { inputTokens: 11_800, outputTokens: 600, cacheReadTokens: 40, cacheWriteTokens: 0 }
      }),
      makeVersion({ id: 'v2', prompt: 'manual save' }) // no usage -> no token line
    ]
    const wrapper = await mountSuspended(VersionHistory, {
      props: { history, activeVersionId: 'v1' },
      // Render the UTooltip's `text` prop so we can assert the breakdown that a
      // real tooltip would reveal on hover (the global stub drops it).
      global: { stubs: { UTooltip: { props: ['text'], template: '<div><slot /><i class="tip">{{ text }}</i></div>' } } }
    })
    // Headline is output only — 11.8k input + 40 cache is the prompt, not the answer.
    expect(wrapper.text()).toContain('600 tokens')
    expect(wrapper.text()).not.toContain('12.4k tokens')
    // The breakdown rides in the tooltip, not a title attribute.
    expect(wrapper.find('i.tip').text()).toBe('in 11.8k · out 600 · cache 40')
    // The second (manual-save) version has no usage → no tooltip breakdown.
    expect(wrapper.findAll('i.tip')).toHaveLength(1)
  })

  it('shows the empty-state text when history is empty', async () => {
    const wrapper = await mountSuspended(VersionHistory, {
      props: { history: [], activeVersionId: null }
    })
    expect(wrapper.text()).toContain('No versions yet.')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })
})
