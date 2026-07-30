import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VersionRail from '~/components/widgets/VersionRail.vue'
import type { WidgetVersion } from '~/widgets/db'

// The rail replaced the "Versions (n)" accordion at the foot of the widget chat: a
// permanent timeline down the right edge, newest at the top, one node per build.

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

// Render the UTooltip's `text` prop so the node's summary can be asserted.
const stubs = {
  UTooltip: { props: ['text'], template: '<div><slot /><i class="tip">{{ text }}</i></div>' }
}

describe('VersionRail', () => {
  it('numbers the nodes newest-first, so the top one is the latest build', async () => {
    const history = [
      makeVersion({ id: 'v3', prompt: 'third' }),
      makeVersion({ id: 'v2', prompt: 'second' }),
      makeVersion({ id: 'v1', prompt: 'first' })
    ]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v3' },
      global: { stubs }
    })

    const nodes = wrapper.findAll('.version-node')
    expect(nodes).toHaveLength(3)
    expect(nodes.map((n) => n.find('.version-node-dot').text())).toEqual(['3', '2', '1'])
  })

  it('marks the loaded version and caps the line at the first and last nodes', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v1' },
      global: { stubs }
    })

    const nodes = wrapper.findAll('.version-node')
    expect(nodes[0]!.classes()).toContain('version-node--first')
    expect(nodes[0]!.classes()).not.toContain('version-node--active')
    expect(nodes[1]!.classes()).toContain('version-node--last')
    expect(nodes[1]!.classes()).toContain('version-node--active')
    expect(nodes[1]!.attributes('aria-current')).toBe('true')
  })

  it('emits select with the clicked version id', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v2' },
      global: { stubs }
    })

    await wrapper.findAll('.version-node')[1]!.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['v1'])
  })

  // The rail is 44px wide, so what identifies a version lives in its tooltip.
  it('summarises each version with its number, time, spend and prompt', async () => {
    const history = [
      makeVersion({
        id: 'v1',
        prompt: 'btc candlestick chart',
        usage: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }
      })
    ]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v1' },
      global: { stubs }
    })

    // The head tooltip counts them; the node tooltip identifies one.
    const tips = wrapper.findAll('.tip').map((t) => t.text())
    expect(tips[0]).toBe('Versions (1)')
    expect(tips[1]).toContain('v1')
    expect(tips[1]).toContain('1k tokens')
    expect(tips[1]).toContain('btc candlestick chart')
  })

  it('truncates a long prompt in the tooltip instead of stretching it', async () => {
    const history = [makeVersion({ id: 'v1', prompt: 'x'.repeat(200) })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: null },
      global: { stubs }
    })

    const tip = wrapper.findAll('.tip')[1]!.text()
    expect(tip).toContain('…')
    expect(tip.length).toBeLessThan(140)
  })
})
