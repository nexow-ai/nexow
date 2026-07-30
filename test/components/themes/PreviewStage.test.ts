import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PreviewStage from '~/components/themes/PreviewStage.vue'
import { useAppearance, __resetAppearanceApplyLayer } from '~/composables/settings/useAppearance'
import { setPremiumTier } from '~/billing/entitlements'

// The stage's whole value rests on ONE property: it wears the same classes the
// app wears, so the stylesheet the apply layer emitted paints it identically. A
// preview that re-implemented the look would drift the first time a pattern
// changed — and drift silently, since it would still look plausible.
//
// So what's pinned here is the class contract and the two things the stage says
// that the rest of the editor can't: what will ACTUALLY render (gated), and when
// that differs from what's saved.

describe('ThemesPreviewStage', () => {
  beforeEach(() => {
    __resetAppearanceApplyLayer()
    localStorage.clear()
    setPremiumTier('free')
  })

  it('wears the real canvas / widget / toast classes', async () => {
    const wrapper = await mountSuspended(PreviewStage)
    const html = wrapper.html()
    expect(html).toContain('canvas-grid')
    expect(html).toContain('canvas-pattern--dots')
    // The widget boxes carry the hook the apply layer's surface + hover rules
    // target (`html:root .widget-shell`), so those prefs are previewed for real.
    expect(wrapper.findAll('.widget-shell').length).toBe(2)
    expect(html).toContain('toast-glass')
  })

  it('follows the pattern, vignette and aurora prefs', async () => {
    const wrapper = await mountSuspended(PreviewStage)
    const { prefs } = useAppearance()
    setPremiumTier('sponsor')
    prefs.value.canvasPattern = 'topo'
    prefs.value.canvasVignette = 'strong'
    prefs.value.canvasAurora = true
    await nextTick()

    expect(wrapper.html()).toContain('canvas-pattern--topo')
    expect(wrapper.find('.canvas-vignette').exists()).toBe(true)
    expect(wrapper.findAll('.canvas-aurora__blob').length).toBe(2)
  })

  it('shows what RENDERS, not what is saved, and says so', async () => {
    const wrapper = await mountSuspended(PreviewStage)
    const { prefs } = useAppearance()
    // A Sponsor pattern on a free account: the stage keeps painting dots (which
    // is the truth), and the ribbon explains why rather than leaving the picker
    // and the preview quietly disagreeing.
    prefs.value.canvasPattern = 'circuit'
    await nextTick()

    expect(wrapper.html()).toContain('canvas-pattern--dots')
    expect(wrapper.html()).not.toContain('canvas-pattern--circuit')
    const ribbon = wrapper.find('.over-reach')
    expect(ribbon.exists()).toBe(true)
    expect(ribbon.text()).toContain('Sponsor')
  })

  it('carries no upsell once the plan covers the look', async () => {
    const wrapper = await mountSuspended(PreviewStage)
    const { prefs } = useAppearance()
    prefs.value.canvasPattern = 'circuit'
    await nextTick()
    expect(wrapper.find('.over-reach').exists()).toBe(true)

    setPremiumTier('sponsor')
    await nextTick()
    expect(wrapper.find('.over-reach').exists()).toBe(false)
    expect(wrapper.html()).toContain('canvas-pattern--circuit')
  })

  it('collapses so it never crowds out the controls', async () => {
    const wrapper = await mountSuspended(PreviewStage)
    expect(wrapper.find('.canvas-grid').exists()).toBe(true)
    await wrapper.find('button[aria-expanded]').trigger('click')
    expect(wrapper.find('.canvas-grid').exists()).toBe(false)
  })
})
