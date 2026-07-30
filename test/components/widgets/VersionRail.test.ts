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
    usage: over.usage,
    provenance: over.provenance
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

  // The rail is narrow, so what identifies a version lives in its tooltip.
  it('summarises each version with its number, commit id, time, spend and prompt', async () => {
    const history = [
      makeVersion({
        id: '3f9a2c14-88b0-4d6e-9a11-7c2e5b0d1234',
        prompt: 'btc candlestick chart',
        usage: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }
      })
    ]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: history[0]!.id },
      global: { stubs }
    })

    // The head tooltip counts them; the node tooltip identifies one.
    const tips = wrapper.findAll('.tip').map((t) => t.text())
    expect(tips[0]).toBe('Versions (1)')
    expect(tips[1]).toContain('v1')
    // Git-style short id: dashes stripped, first 7 chars — same spelling as the
    // chat's "Widget updated" chip, so the two surfaces name a version identically.
    expect(tips[1]).toContain('3f9a2c1')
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

  // ---- when + who --------------------------------------------------------
  // A rail that only counts builds can't answer "which of these is last night's?"
  // or "is this one mine or the author's?", so both facts are ON the node.
  // Day and clock are separate spans on purpose — a narrow panel stacks them — so
  // both are asserted individually rather than as one formatted string.
  it('stamps each node with the date AND the time it landed', async () => {
    // 2023-11-14T22:13:20Z — asserted through the same Intl calls the component
    // makes, so the test doesn't pin the runner to one locale or timezone.
    const createdAt = 1_700_000_000_000
    const wrapper = await mountSuspended(VersionRail, {
      props: { history: [makeVersion({ createdAt })], activeVersionId: 'v1' },
      global: { stubs }
    })

    expect(wrapper.find('.version-node-day').text())
      .toBe(new Date(createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' }))
    expect(wrapper.find('.version-node-clock').text())
      .toBe(new Date(createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
  })

  // The handle is denormalized onto the version at commit time, so an installed
  // widget keeps naming the author who actually wrote that build.
  it('shows the committer handle from the version provenance', async () => {
    const history = [
      makeVersion({ id: 'v2', provenance: { origin: 'ai', authorUsername: 'quantium' } }),
      makeVersion({ id: 'v1', provenance: { origin: 'ai', authorUsername: 'someone-else' } })
    ]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v2' },
      global: { stubs }
    })

    expect(wrapper.findAll('.version-node-author').map((n) => n.text())).toEqual(['@quantium', '@someone-else'])
    expect(wrapper.findAll('.tip')[1]!.text()).toContain('@quantium')
  })

  // Versions predating provenance (and those committed signed-out / in privacy mode)
  // have nobody to attribute to — better blank than invented.
  it('omits the handle when the version carries no attribution', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: { history: [makeVersion()], activeVersionId: 'v1' },
      global: { stubs }
    })

    expect(wrapper.find('.version-node-author').exists()).toBe(false)
  })

  // ---- jump vs load ------------------------------------------------------
  // The host decides which versions have a reachable build turn; the rail only
  // renders the affordance, so a node never advertises a jump that lands nowhere.
  it('jumps to the build message for a jumpable version and loads any other', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v2', jumpableIds: ['v1'] },
      global: { stubs }
    })

    const nodes = wrapper.findAll('.version-node')
    await nodes[1]!.trigger('click')
    expect(wrapper.emitted('jump')?.[0]).toEqual(['v1'])
    expect(wrapper.emitted('select')).toBeUndefined()

    await nodes[0]!.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['v2'])
    expect(wrapper.emitted('jump')).toHaveLength(1)
  })

  it('marks only the jumpable nodes, in the icon and in the label', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v2', jumpableIds: ['v1'] },
      global: { stubs }
    })

    const nodes = wrapper.findAll('.version-node')
    expect(nodes[0]!.find('.version-node-jump').exists()).toBe(false)
    expect(nodes[1]!.find('.version-node-jump').exists()).toBe(true)
    expect(nodes[0]!.attributes('aria-label')).not.toContain('jump')
    expect(nodes[1]!.attributes('aria-label')).toContain('jump to the message that built it')
  })
})
