// Renders the app's own bundled connection docs. The source is trusted by
// construction (connectionDocs' import.meta.glob over our own markdown), but the
// shared renderer sanitizes anyway as defence-in-depth — so that a future change
// which ever routes untrusted markdown through here cannot inject a handler.
//
// That belt-and-braces property is exactly what is worth a test: it is invisible
// until the day it matters.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MarkdownView from '~/components/connections/MarkdownView.vue'

const mount = (source: string) =>
  mountSuspended(MarkdownView, { props: { source } })

describe('ConnectionsMarkdownView', () => {
  it('renders a doc as HTML', async () => {
    const wrapper = await mount('## Auth\n\nCreate an API key in the dashboard.')

    expect(wrapper.html()).toContain('<h2')
    expect(wrapper.text()).toContain('Create an API key in the dashboard.')
  })

  it('renders lists and inline code the docs actually use', async () => {
    const wrapper = await mount('- set `apiKey`\n- set `secret`')

    expect(wrapper.html()).toContain('<li>')
    expect(wrapper.html()).toContain('<code>')
  })

  // Docs link out to venue dashboards constantly.
  it('keeps outbound links', async () => {
    const wrapper = await mount('[Binance API keys](https://binance.com/keys)')

    expect(wrapper.html()).toContain('href="https://binance.com/keys"')
  })

  // The docs are ours today; the sanitizer is what keeps this safe if that ever
  // stops being true.
  it('still strips a script, even from a trusted source', async () => {
    const wrapper = await mount('Docs\n\n<script>alert(1)</script>')

    expect(wrapper.html()).not.toContain('<script')
  })

  it('still strips an inline handler', async () => {
    const wrapper = await mount('<img src="x" onerror="alert(1)">')

    expect(wrapper.html()).not.toContain('onerror')
  })

  it('renders an empty doc without breaking', async () => {
    const wrapper = await mount('')

    expect(wrapper.html()).toBeTruthy()
  })
})
