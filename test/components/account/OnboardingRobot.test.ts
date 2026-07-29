import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import OnboardingRobot from '~/components/account/OnboardingRobot.vue'

/** NEXO is a puppet: the parent sets `state` and the robot must actually change.
 *  These assert the expression is STATE, not just motion — the bits that must
 *  survive prefers-reduced-motion (where every animation is switched off). */
describe('OnboardingRobot', () => {
  it('renders one inline SVG carrying the state class', async () => {
    const wrapper = await mountSuspended(OnboardingRobot, { props: { state: 'talking' } })
    const svg = wrapper.find('svg.nexo')
    expect(svg.exists()).toBe(true)
    expect(svg.classes()).toContain('is-talking')
  })

  it('wears the accent it is given, and falls back to the theme primary', async () => {
    const themed = await mountSuspended(OnboardingRobot, { props: { accent: '#8b5cf6' } })
    expect(themed.find('svg').attributes('style')).toContain('#8b5cf6')

    const plain = await mountSuspended(OnboardingRobot, { props: { accent: null } })
    expect(plain.find('svg').attributes('style')).toContain('var(--ui-primary)')
  })

  it('swaps the waveform mouth for a smile when happy', async () => {
    const talking = await mountSuspended(OnboardingRobot, { props: { state: 'talking' } })
    expect(talking.findAll('.mouth-bar').length).toBe(5)
    expect(talking.find('.smile').exists()).toBe(false)

    const happy = await mountSuspended(OnboardingRobot, { props: { state: 'happy' } })
    expect(happy.find('.smile').exists()).toBe(true)
    expect(happy.findAll('.mouth-bar').length).toBe(0)
  })

  it('only carries a direction while pointing, so idle never leans', async () => {
    const pointing = await mountSuspended(OnboardingRobot, {
      props: { state: 'pointing', dir: 'left' }
    })
    expect(pointing.find('svg').classes()).toContain('dir-left')

    const idle = await mountSuspended(OnboardingRobot, { props: { state: 'idle', dir: 'left' } })
    expect(idle.find('svg').classes()).not.toContain('dir-left')
  })

  it('is labelled for assistive tech rather than announced as raw markup', async () => {
    const wrapper = await mountSuspended(OnboardingRobot)
    const svg = wrapper.find('svg')
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).toBeTruthy()
  })
})
