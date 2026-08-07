// The site mark that leads a website widget's title in the box header (and the
// collapsed tile). Live embeds resolve through useWidgetEmbeds; when the runtime
// is gone the URL is recovered from the saved code — otherwise the favicon would
// vanish the moment the user opened the URL editor or parked the widget as a tile.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmbedSiteIcon from '~/components/widgets/EmbedSiteIcon.vue'
import { useWidgetEmbeds } from '~/composables/widgets/useWidgetEmbeds'
import { embedWidgetCode } from '~/utils/dashboard/embedWidget'
import type { EmbeddedMedia } from '~/widgets/embedMedia'

const dbState = { code: '' as string }
vi.mock('~/widgets/db', () => ({
  getActiveVersion: vi.fn(async () => (dbState.code ? { code: dbState.code } : null))
}))

const stubs = {
  LibrarySiteIcon: {
    props: ['url', 'size'],
    template: '<img data-testid="site-icon" :src="url" :data-size="size" />'
  }
}

const webPage = (url: string): EmbeddedMedia => ({
  kind: 'iframe',
  provider: 'web',
  url,
  title: 'A page',
  allow: 'fullscreen'
})

async function mount(widgetId = 'w1') {
  return mountSuspended(EmbedSiteIcon, {
    props: { widgetId, size: 'md' },
    global: { stubs }
  })
}

describe('WidgetsEmbedSiteIcon', () => {
  beforeEach(() => {
    dbState.code = ''
    const { embeds } = useWidgetEmbeds()
    embeds.value = {}
  })

  it('shows the live embed URL when the runtime has registered one', async () => {
    useWidgetEmbeds().setWidgetEmbed('w1', webPage('https://www.bloomberg.com/markets'))
    const wrapper = await mount()
    await flushPromises()

    const icon = wrapper.find('[data-testid="site-icon"]')
    expect(icon.exists()).toBe(true)
    expect(icon.attributes('src')).toBe('https://www.bloomberg.com/markets')
  })

  // Runtime clears on edit / tile / teardown. The mark has to keep working from
  // the saved starter module, or the header loses its favicon mid-edit.
  it('falls back to the URL in the saved code when the runtime is idle', async () => {
    dbState.code = embedWidgetCode({ url: 'https://example.com/rates' })
    const wrapper = await mount()
    await flushPromises()

    const icon = wrapper.find('[data-testid="site-icon"]')
    expect(icon.exists()).toBe(true)
    expect(icon.attributes('src')).toBe('https://example.com/rates')
  })

  it('renders nothing (and the fallback slot) for a non-embed widget', async () => {
    dbState.code = 'export async function render(ctx) { ctx.mount.textContent = "hi" }'
    const wrapper = await mountSuspended(EmbedSiteIcon, {
      props: { widgetId: 'w1' },
      slots: { default: '<span data-testid="fallback">glyph</span>' },
      global: { stubs }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="site-icon"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="fallback"]').exists()).toBe(true)
  })
})
