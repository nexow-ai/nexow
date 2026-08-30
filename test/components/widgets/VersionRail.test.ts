import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VersionRail from '~/components/widgets/VersionRail.vue'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'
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

// Render the UTooltip's `text` prop, and the UPopover's `#content` slot inline, so
// both the head label and the per-node hover card can be asserted. The real popover
// portals its content to <body> and only mounts it on hover, neither of which this
// suite is here to test.
const stubs = {
  UTooltip: { props: ['text'], template: '<div><slot /><i class="tip">{{ text }}</i></div>' },
  UPopover: { template: '<div><slot /><div class="pop"><slot name="content" /></div></div>' },
  UIcon: true,
  // Who an author IS, and what you can do with them, is CommunityAuthorChip's job
  // (and its own suite). Here it is a marker: what matters is that the rail hands it
  // the right person for each commit.
  CommunityAuthorChip: {
    props: ['authorId', 'authorUsername', 'count', 'dense'],
    template: '<span class="author-chip-stub" :data-author="authorUsername" :data-author-id="authorId" :data-count="count" />'
  }
}

describe('VersionRail', () => {
  beforeEach(() => {
    usePersistedBooleanState('nexow-version-rail-collapsed', false).value = false
  })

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
    expect(nodes.map((n) => n.find('.version-node-dot').text())).toEqual(['2', '1', '0'])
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

  // Reading and running came apart when the rail stopped restoring what it selects
  // (see useWidgetVersionPick), so the rail has two marks to draw: the version the
  // widget RUNS, and the version the editor is SHOWING.
  it('marks the version being read apart from the one being run', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v2', selectedVersionId: 'v1' },
      global: { stubs }
    })

    const nodes = wrapper.findAll('.version-node')
    expect(nodes[0]!.classes()).toContain('version-node--active')
    expect(nodes[0]!.classes()).not.toContain('version-node--selected')
    expect(nodes[1]!.classes()).toContain('version-node--selected')
    // The reading head is a hollow ring, never a second "this is live" dot.
    expect(nodes[1]!.classes()).not.toContain('version-node--active')
  })

  it('draws one mark when the version being read IS the one running', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v2', selectedVersionId: 'v2' },
      global: { stubs }
    })

    expect(wrapper.findAll('.version-node--selected')).toHaveLength(0)
    expect(wrapper.findAll('.version-node--active')).toHaveLength(1)
  })

  it('badges the card of the version being read', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v2', selectedVersionId: 'v1' },
      global: { stubs }
    })

    const cards = wrapper.findAll('.version-card')
    // [0] is the head card; the node cards follow in rail order.
    expect(cards[1]!.text()).toContain('Loaded')
    expect(cards[2]!.text()).toContain('Reading')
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

  // ---- the hover card ----------------------------------------------------
  // The rail is narrow, so what fully identifies a version lives in the card it
  // opens on hover — five facts and a sentence of prose, which is more than a
  // tooltip's one flat string can carry.
  it('opens a card with the version number, commit id, time, spend and prompt', async () => {
    const history = [
      makeVersion({
        id: '3f9a2c14-88b0-4d6e-9a11-7c2e5b0d1234',
        prompt: 'btc candlestick chart',
        createdAt: 1_700_000_000_000,
        usage: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
        provenance: { origin: 'ai', authorUsername: 'quantium' }
      })
    ]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: history[0]!.id },
      global: { stubs }
    })

    const card = wrapper.find('.version-rail-track .version-card')
    expect(card.find('.version-card-n').text()).toBe('v0')
    // Git-style short id: dashes stripped, first 7 chars — same spelling as the
    // chat's "Widget updated" chip, so the two surfaces name a version identically.
    expect(card.find('.version-card-id').text()).toBe('3f9a2c1')
    expect(card.find('.version-card-meta').text()).toContain('200 tokens')
    // The committer is a person chip, not a bare handle: reachable, not just named.
    expect(card.find('.author-chip-stub').attributes('data-author')).toBe('quantium')
    expect(card.find('.version-card-prompt').text()).toBe('btc candlestick chart')
  })

  it('badges the card of the version that is currently loaded', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v1' },
      global: { stubs }
    })

    const badges = wrapper.findAll('.version-rail-track .version-card').map((c) => c.find('.version-card-loaded').exists())
    expect(badges).toEqual([false, true])
    expect(wrapper.find('.version-card-loaded').text()).toBe('Loaded')
  })

  it('shows the jump hint on the card only when the version can be jumped to', async () => {
    const history = [makeVersion({ id: 'v2' }), makeVersion({ id: 'v1' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v2', jumpableIds: ['v1'] },
      global: { stubs }
    })

    const hints = wrapper.findAll('.version-rail-track .version-card').map((c) => c.find('.version-card-hint').exists())
    expect(hints).toEqual([false, true])
  })

  // CSS clamps the card's prompt to a few lines; this caps what reaches the DOM at
  // all, so one novel-length prompt can't bloat every node in the rail.
  it('caps a very long prompt before it reaches the card', async () => {
    const history = [makeVersion({ id: 'v1', prompt: 'x'.repeat(2000) })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: null },
      global: { stubs }
    })

    const prompt = wrapper.find('.version-rail-track .version-card-prompt').text()
    expect(prompt).toContain('…')
    expect(prompt.length).toBeLessThanOrEqual(240)
  })

  it('leaves out the prompt line entirely when a version has no prompt', async () => {
    const history = [makeVersion({ id: 'v1', prompt: '' })]
    const wrapper = await mountSuspended(VersionRail, {
      props: { history, activeVersionId: 'v1' },
      global: { stubs }
    })

    expect(wrapper.find('.version-card-prompt').exists()).toBe(false)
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
    expect(wrapper.findAll('.version-rail-track .author-chip-stub')[0]!.attributes('data-author')).toBe('quantium')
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

  // ---- inherited history -------------------------------------------------
  // An installed / community-added widget carries commits made before this copy
  // existed. Their code is not here, but their authors are — and without them the
  // rail showed a widget with a long history as though it had been born complete on
  // the installer's canvas.
  it('draws inherited commits and local versions as one timeline, numbered from inception', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: {
        history: [makeVersion({ id: 'v2', createdAt: 40 })],
        ancestry: [
          { createdAt: 10, origin: 'ai', codeHash: 'h1', authorUsername: 'alice' },
          { createdAt: 20, origin: 'ai', codeHash: 'h2', authorUsername: 'alice' }
        ],
        activeVersionId: 'v2'
      },
      global: { stubs }
    })

    const nodes = wrapper.findAll('.version-node')
    expect(nodes).toHaveLength(3)
    // Newest first, and the numbering counts the inherited commits — so `v2` names
    // the same commit here as on the machine it was published from.
    expect(nodes.map((n) => n.find('.version-node-dot').text())).toEqual(['2', '1', '0'])
    expect(nodes[0]!.classes()).not.toContain('version-node--ancestor')
    expect(nodes[1]!.classes()).toContain('version-node--ancestor')
    expect(nodes[2]!.classes()).toContain('version-node--ancestor')
    expect(nodes[2]!.find('.version-node-author').text()).toBe('@alice')
  })

  // A capped history keeps both ends and drops the middle, so the ordinals it carries
  // are honest but not contiguous. The rail must show them as they are — renumbering
  // would make this copy disagree with the one it was installed from about what a
  // version number means, which is the only reason to number them at all.
  it('honours carried ordinals instead of renumbering by position', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: {
        history: [makeVersion({ id: 'v-local', createdAt: 400 })],
        ancestry: [
          { createdAt: 10, origin: 'ai', codeHash: 'h1', authorUsername: 'alice', n: 1 },
          { createdAt: 300, origin: 'ai', codeHash: 'h2', authorUsername: 'bob', n: 244 }
        ],
        activeVersionId: 'v-local'
      },
      global: { stubs }
    })

    const nodes = wrapper.findAll('.version-node')
    expect(nodes.map((n) => n.find('.version-node-dot').text())).toEqual(['245', '244', '1'])
  })

  it('says how many commits are missing where the record was trimmed', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: {
        history: [],
        ancestry: [
          { createdAt: 10, origin: 'ai', codeHash: 'h1', n: 1 },
          { createdAt: 300, origin: 'ai', codeHash: 'h2', n: 244 }
        ],
        activeVersionId: null
      },
      global: { stubs }
    })

    // 242 commits sit between #1 and #244 and did not travel with this copy.
    const gaps = wrapper.findAll('.version-gap')
    expect(gaps).toHaveLength(1)
    expect(gaps[0]!.text()).toContain('242')
  })

  it('draws no gap when the history is continuous', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: {
        history: [makeVersion({ id: 'v2', createdAt: 40 })],
        ancestry: [{ createdAt: 10, origin: 'ai', codeHash: 'h1', n: 1 }],
        activeVersionId: 'v2'
      },
      global: { stubs }
    })

    expect(wrapper.findAll('.version-gap')).toHaveLength(0)
  })

  it('keeps an inherited commit inert — there is no code here to load', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: {
        history: [],
        ancestry: [{ createdAt: 10, origin: 'ai', codeHash: 'h1', authorUsername: 'alice' }],
        activeVersionId: null
      },
      global: { stubs }
    })

    const node = wrapper.find('.version-node')
    expect(node.attributes('aria-disabled')).toBe('true')
    await node.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(wrapper.emitted('jump')).toBeUndefined()
    // …and it says so rather than looking like a version that failed to load.
    expect(wrapper.find('.version-rail-track .version-card-note').text()).toContain("isn't stored on this device")
  })

  // The fork point is the one node on the line that is about identity, not code.
  it('marks the commit where the widget forked', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: {
        history: [
          makeVersion({ id: 'v2', createdAt: 40, provenance: { origin: 'ai', authorUsername: 'bob', fork: true } }),
          makeVersion({ id: 'v1', createdAt: 30, provenance: { origin: 'ai', authorUsername: 'alice' } })
        ],
        activeVersionId: 'v2'
      },
      global: { stubs }
    })

    const nodes = wrapper.findAll('.version-node')
    expect(nodes[0]!.classes()).toContain('version-node--fork')
    expect(nodes[0]!.find('.version-node-forkmark').exists()).toBe(true)
    expect(nodes[1]!.classes()).not.toContain('version-node--fork')
    expect(wrapper.findAll('.version-rail-track .version-card-hint')[0]!.text()).toContain('Forked here')
  })

  it('names a commit by its content hash, which survives being copied', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: {
        history: [makeVersion({ id: 'local-id-not-shown', provenance: { origin: 'ai', codeHash: 'abcdef1234567890' } })],
        activeVersionId: null
      },
      global: { stubs }
    })
    // Version ids are re-minted on every install; the hash is the same commit
    // everywhere, so it is what the rail names.
    expect(wrapper.find('.version-rail-track .version-card-id').text()).toBe('abcdef1')
  })

  // ---- identity ----------------------------------------------------------
  it('answers what the widget IS: its id, who started it and everyone who committed', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: {
        history: [makeVersion({ id: 'v2', provenance: { origin: 'ai', authorId: 'bob-id', authorUsername: 'bob' } })],
        ancestry: [{ createdAt: 10, origin: 'ai', codeHash: 'h1', authorId: 'alice-id', authorUsername: 'alice' }],
        activeVersionId: 'v2',
        lineage: {
          id: '3f9a2c14-88b0-4d6e-9a11-7c2e5b0d1234',
          createdAt: 10,
          originAuthorId: 'alice-id',
          originAuthorUsername: 'alice',
          installedFrom: { source: 'marketplace', at: 99, authorUsername: 'alice' }
        }
      },
      global: { stubs }
    })

    const head = wrapper.findAll('.version-card')[0]!
    expect(head.find('.version-card-id').text()).toBe('3f9a2c1')
    expect(head.text()).toContain('Started by @alice')
    expect(head.find('.version-card-note').text()).toContain('marketplace')
    // Every contributor, each as a reachable person.
    expect(head.findAll('.author-chip-stub').map((a) => a.attributes('data-author'))).toEqual(['alice', 'bob'])
    expect(head.findAll('.author-chip-stub').map((a) => a.attributes('data-count'))).toEqual(['1', '1'])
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

  it('places a collapse control after the Git history title', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: { history: [makeVersion({ id: 'v1' })], activeVersionId: 'v1' },
      global: { stubs }
    })

    const head = wrapper.find('.version-rail-head')
    const title = head.find('.version-rail-title')
    const toggle = head.find('.version-rail-toggle')
    expect(title.text()).toBe('Git history')
    expect(toggle.exists()).toBe(true)
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(title.element.compareDocumentPosition(toggle.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('collapses and expands the column from that control', async () => {
    const wrapper = await mountSuspended(VersionRail, {
      props: { history: [makeVersion({ id: 'v1' })], activeVersionId: 'v1' },
      global: { stubs }
    })

    const toggle = wrapper.find('.version-rail-toggle')
    await toggle.trigger('click')
    expect(wrapper.find('.version-rail').classes()).toContain('version-rail--collapsed')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.attributes('aria-label')).toContain('Expand')

    await toggle.trigger('click')
    expect(wrapper.find('.version-rail').classes()).not.toContain('version-rail--collapsed')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.attributes('aria-label')).toContain('Collapse')
  })
})
