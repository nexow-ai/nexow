import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import OnboardingTerminal from '~/components/account/OnboardingTerminal.vue'
import { useOnboarding } from '~/composables/account/useOnboarding'
import { useAppearance } from '~/composables/settings/useAppearance'
import { emptyAnswers } from '~/onboarding/script'

const tick = (ms = 40) => new Promise(r => setTimeout(r, ms))

/** Reduced motion makes the typewriter instant, so the conversation can be driven
 *  turn by turn without waiting on animation. */
beforeEach(() => {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('prefers-reduced-motion'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia
  useOnboarding().answers.value = emptyAnswers()
})

async function boot() {
  const wrapper = await mountSuspended(OnboardingTerminal)
  await tick(120) // boot chatter + greeting + first question
  return wrapper
}

describe('OnboardingTerminal', () => {
  it('boots, greets and asks for a name', async () => {
    const wrapper = await boot()
    const text = wrapper.text()
    expect(text).toContain('booting nexo')
    expect(text).toContain("I'm NEXO")
    expect(text).toContain('what should I call you?')
    expect(wrapper.find('.term-input').exists()).toBe(true)
  })

  it('is a labelled modal dialog', async () => {
    const wrapper = await boot()
    const dialog = wrapper.find('.term')
    expect(dialog.attributes('role')).toBe('dialog')
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-label')).toBeTruthy()
  })

  it("announces the robot's lines, not the user's own echoes", async () => {
    const wrapper = await boot()
    const live = wrapper.find('[aria-live="polite"]')
    expect(live.exists()).toBe(true)
    expect(live.text()).toContain('what should I call you?')

    // The visible transcript is decoration.
    expect(wrapper.find('.term-line').attributes('aria-hidden')).toBe('true')
  })

  it('records the name and moves on to the colour question', async () => {
    const wrapper = await boot()
    const input = wrapper.find('.term-input')
    await input.setValue('Alex')
    await wrapper.find('form').trigger('submit')
    await tick(120)

    expect(useOnboarding().answers.value.name).toBe('Alex')
    expect(wrapper.text()).toContain('Alex. Got it')
    expect(wrapper.text()).toContain('favourite colour')
    // The colour question offers real swatches.
    expect(wrapper.findAll('.swatch').length).toBeGreaterThan(0)
  })

  it('applies a picked colour to the live theme accent, in both modes', async () => {
    const wrapper = await boot()
    await wrapper.find('.term-input').setValue('Alex')
    await wrapper.find('form').trigger('submit')
    await tick(120)

    await wrapper.findAll('.swatch')[0]!.trigger('click')
    await tick(120)

    const { answers } = useOnboarding()
    expect(answers.value.color).toBe('#10b981')

    // A favourite colour isn't a light-or-dark preference — it lands on both.
    const { prefs } = useAppearance()
    expect(prefs.value.themes.light.accent).toEqual({ type: 'custom', hex: '#10b981' })
    expect(prefs.value.themes.dark.accent).toEqual({ type: 'custom', hex: '#10b981' })
  })

  it('asks again instead of guessing when the colour is not a colour', async () => {
    const wrapper = await boot()
    await wrapper.find('.term-input').setValue('Alex')
    await wrapper.find('form').trigger('submit')
    await tick(120)

    await wrapper.find('.term-input').setValue('chartreuse')
    await wrapper.find('form').trigger('submit')
    await tick(120)

    expect(wrapper.text()).toContain("not in my paint box")
    expect(useOnboarding().answers.value.color).toBeNull()
  })

  it('offers a way out at every point', async () => {
    const wrapper = await boot()
    await wrapper.find('.term-skip').trigger('click')
    expect(wrapper.emitted('done')).toBeTruthy()
  })
})
