import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockComponent, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import DocsTab from '~/components/widgets/DocsTab.vue'
import { CREATE_DOCS_PROMPT } from '~/widgets/docs'
import type { WidgetFile } from '~/widgets/files'

// The markdown renderer is Shiki-backed and async; the tab's job is picking WHICH source
// reaches it, so the stub surfaces exactly that.
mockComponent('CodeMarkdownBody', {
  props: ['source'],
  template: '<div data-testid="md">{{ source }}</div>'
})

mockComponent('UButton', {
  props: ['label', 'icon', 'color', 'variant'],
  emits: ['click'],
  template: '<button :data-color="color" data-testid="btn" @click="$emit(\'click\')">{{ label }}</button>'
})

mockComponent('UBadge', {
  props: ['label'],
  template: '<span data-testid="badge">{{ label }}</span>'
})

mockComponent('WidgetsDocsGeneratingArt', {
  template: '<div data-testid="docs-loader" />'
})

const sending = ref(false)
const backgroundBuilding = ref(false)
const chatError = ref<string | null>(null)
const stop = vi.fn()
const send = vi.fn<() => Promise<{ builtVersion: boolean } | null>>(async () => ({ builtVersion: true }))
vi.mock('~/composables/widgets/useWidgetChat', () => ({
  useWidgetChat: () => ({ sending, backgroundBuilding, send, stop, error: chatError })
}))

const README = '# Sun clock\n\nSunrise and sunset for one place.'
const f = (path: string, code: string): WidgetFile => ({ path, code })

function mount(files: WidgetFile[]) {
  return mountSuspended(DocsTab, { props: { widgetId: 'w1', files } })
}

beforeEach(() => {
  sending.value = false
  backgroundBuilding.value = false
  chatError.value = null
  vi.clearAllMocks()
})

describe('DocsTab', () => {
  it('renders the README by default', async () => {
    const wrapper = await mount([f('index.js', 'code'), f('README.md', README)])
    expect(wrapper.find('[data-testid="md"]').text()).toBe(README)
    expect(wrapper.text()).toContain('README.md')
  })

  it('shows no switcher for a single doc — one chip teaches nothing', async () => {
    const wrapper = await mount([f('index.js', 'code'), f('README.md', README)])
    expect(wrapper.find('.docs-switch').exists()).toBe(false)
  })

  it('lists README first, then docs/* sorted, and switches between them', async () => {
    const wrapper = await mount([
      f('docs/zebra.md', '# Zebra'),
      f('index.js', 'code'),
      f('docs/api.md', '# API'),
      f('README.md', README)
    ])
    const chips = wrapper.find('.docs-switch').findAll('button')
    expect(chips.map((b) => b.text())).toEqual(['README.md', 'api.md', 'zebra.md'])

    await chips[1]!.trigger('click')
    expect(wrapper.find('[data-testid="md"]').text()).toBe('# API')
  })

  it('never renders code files', async () => {
    const wrapper = await mount([f('index.js', 'const secret = 1'), f('README.md', README)])
    expect(wrapper.text()).not.toContain('const secret = 1')
  })

  it('shows an empty state that says where docs come from, with a Create docs button', async () => {
    const wrapper = await mount([f('index.js', 'code')])
    expect(wrapper.find('[data-testid="md"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('No docs yet')
    expect(wrapper.text()).toContain('README.md')
    expect(wrapper.find('[data-testid="create-docs"]').text()).toBe('Create docs')
  })

  it('sends the docs-only builder prompt when Create docs is clicked', async () => {
    const wrapper = await mount([f('index.js', 'code')])
    await wrapper.find('[data-testid="create-docs"]').trigger('click')
    await flushPromises()

    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(CREATE_DOCS_PROMPT)
    expect(CREATE_DOCS_PROMPT).toContain('README.md')
    expect(CREATE_DOCS_PROMPT).toContain('Do not change any code files')
  })

  it('shows the generating loader instead of the empty state while a turn is running', async () => {
    sending.value = true
    const wrapper = await mount([f('index.js', 'code')])
    expect(wrapper.find('[data-testid="docs-loader"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="create-docs"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Writing the docs')
    expect(wrapper.text()).toContain('Stop')
  })

  it('shows the same loader for a detached background build', async () => {
    backgroundBuilding.value = true
    const wrapper = await mount([f('index.js', 'code')])
    expect(wrapper.find('[data-testid="docs-loader"]').exists()).toBe(true)
  })

  it('Stop aborts the in-flight docs turn', async () => {
    sending.value = true
    const wrapper = await mount([f('index.js', 'code')])
    const stopBtn = wrapper.findAll('button').find((b) => b.text() === 'Stop')
    await stopBtn!.trigger('click')
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('says so when the docs turn fails, and lets the user try again', async () => {
    send.mockResolvedValueOnce(null)
    chatError.value = 'Could not reach the AI'
    const wrapper = await mount([f('index.js', 'code')])
    await wrapper.find('[data-testid="create-docs"]').trigger('click')
    await flushPromises()
    await nextTick()

    expect(wrapper.text()).toContain("The docs didn't land")
    expect(wrapper.find('[data-testid="create-docs"]').exists()).toBe(true)
  })

  it('treats a whitespace-only README as a doc, and says the file is empty', async () => {
    // It IS in the tree, so hiding the row would make the file unreachable; the body
    // says why there is nothing under it.
    const wrapper = await mount([f('index.js', 'code'), f('README.md', '   ')])
    expect(wrapper.find('[data-testid="md"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('This file is empty.')
  })

  it('still shows misplaced markdown, flagged rather than hidden', async () => {
    const wrapper = await mount([f('index.js', 'code'), f('README.md', README), f('NOTES.md', '# Notes')])
    const chips = wrapper.find('.docs-switch').findAll('button')
    expect(chips.map((b) => b.text())).toEqual(['README.md', 'NOTES.md'])

    await chips[1]!.trigger('click')
    expect(wrapper.find('[data-testid="md"]').text()).toBe('# Notes')
    expect(wrapper.find('[data-testid="badge"]').text()).toContain('docs/')
  })

  it('falls back when the selected doc vanishes under a rail move', async () => {
    const wrapper = await mount([f('index.js', 'code'), f('README.md', README), f('docs/api.md', '# API')])
    await wrapper.find('.docs-switch').findAll('button')[1]!.trigger('click')
    expect(wrapper.find('[data-testid="md"]').text()).toBe('# API')

    // An older version that never had docs/api.md.
    await wrapper.setProps({ files: [f('index.js', 'code'), f('README.md', README)] })
    await nextTick()
    expect(wrapper.find('[data-testid="md"]').text()).toBe(README)
  })

  it('renders a widget whose only doc is under docs/', async () => {
    const wrapper = await mount([f('index.js', 'code'), f('docs/api.md', '# API')])
    expect(wrapper.find('[data-testid="md"]').text()).toBe('# API')
    expect(wrapper.find('.docs-switch').exists()).toBe(false)
  })
})
