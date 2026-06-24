import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VersionHistory from '~/components/dashboard/VersionHistory.vue'
import type { WidgetVersion } from '~/utils/widgetDb'

function makeVersion(over: Partial<WidgetVersion> = {}): WidgetVersion {
  return {
    id: over.id ?? 'v1',
    prompt: over.prompt ?? 'a prompt',
    code: over.code ?? '',
    createdAt: over.createdAt ?? 1_700_000_000_000,
    parentId: over.parentId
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

  it('shows the empty-state text when history is empty', async () => {
    const wrapper = await mountSuspended(VersionHistory, {
      props: { history: [], activeVersionId: null }
    })
    expect(wrapper.text()).toContain('No versions yet.')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })
})
