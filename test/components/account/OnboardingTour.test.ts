// The onboarding host — three acts (setup → guided tour → send-off) and one
// invariant that matters more than any of them: the tour BORROWS the workspace's
// side panels and must hand them back by every exit route (finish, skip, Esc,
// unmount). These tests pin that hand-back, the deliberate explicit closeAll on
// entering the tour (the per-stop watcher can't do it — the first stops have no
// panel, so its source never changes), the auto-open gate for genuinely new
// accounts, what skipping the setup still gives a new account, and the send-off's
// promise to show the exact prompt it would write — and to write it on the user's
// own workspace rather than over their examples.
//
// The setup and the spotlight have their own suites; here they are stubs that just
// fire the events the host wires up.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, computed, defineComponent, h, type PropType } from 'vue'
import { mockComponent, mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import OnboardingTour from '~/components/account/OnboardingTour.vue'
import { TOUR_STOPS, emptyAnswers, type OnboardingAnswers, type TourStop, type PanelKey } from '~/onboarding/script'
import type { OnboardingPhase } from '~/composables/account/useOnboarding'
import type { AppBootState } from '~/composables/account/useAppBoot'

const stepIndex = ref(0)
const onboarding = {
  seen: ref(false),
  answers: ref<OnboardingAnswers>(emptyAnswers()),
  phase: ref<OnboardingPhase>('idle'),
  stepIndex,
  stop: computed(() => TOUR_STOPS[stepIndex.value] ?? null),
  pendingNewAccount: ref(false),
  markNewAccount: vi.fn(() => { onboarding.pendingNewAccount.value = true }),
  start: vi.fn(),
  beginTour: vi.fn(),
  nextStop: vi.fn(),
  prevStop: vi.fn(),
  dismiss: vi.fn()
}

const bootState = ref<AppBootState>('ready')

const stage = {
  snapshot: vi.fn(),
  showOnly: vi.fn((_panel: PanelKey | undefined, _tab?: string) => {}),
  closeAll: vi.fn(),
  restore: vi.fn()
}

const STARTER_PROMPT = 'A live chart of Bitcoin with candles, volume and a 24h change badge.'
const starter = {
  starterPrompt: vi.fn((_picks: Record<string, string> | undefined, _categories?: readonly string[]) => STARTER_PROMPT),
  createStarterWidget: vi.fn((_picks: Record<string, string> | undefined, _categories?: readonly string[]): string | null => 'w1')
}

const seedStarterPack = vi.fn(async () => 'examples')

/** Just the slice of the workspace store the host touches. */
const dashboards = {
  activeWorkspaceId: ref('home'),
  workspaces: ref([{ id: 'home' }, { id: 'examples' }]),
  setActiveWorkspace: vi.fn((id: string) => { dashboards.activeWorkspaceId.value = id })
}

const signupBonus = {
  offer: vi.fn(),
  acknowledge: vi.fn(),
  seen: ref(false),
  open: ref(false),
  amount: 100_000
}

// When the session's account was created — the fallback "is this a new account?"
// signal for tabs that never ran the signup (the email-confirmation link's tab).
const accountCreatedAt = ref<string | undefined>('2020-01-01T00:00:00Z')
const supabase = {
  auth: {
    getSession: vi.fn(async () => ({ data: { session: { user: { created_at: accountCreatedAt.value } } } }))
  }
}

mockNuxtImport('useOnboarding', () => () => onboarding)
mockNuxtImport('useSupabaseClient', () => () => supabase)
mockNuxtImport('useAppBoot', () => () => ({ bootState }))
mockNuxtImport('useOnboardingStage', () => () => stage)
mockNuxtImport('useOnboardingStarter', () => () => starter)
mockNuxtImport('useSignupBonus', () => () => signupBonus)
mockNuxtImport('useStarterPack', () => () => ({ seedStarterPack }))
mockNuxtImport('useDashboards', () => () => dashboards)

// The dock folds into a puck on idle; the toolbar stop holds it open.
const dock = {
  collapsed: ref(false),
  hold: vi.fn(),
  wake: vi.fn(() => { dock.collapsed.value = false }),
  minimize: vi.fn(() => { dock.collapsed.value = true })
}
mockNuxtImport('useDock', () => () => dock)

// The template asks for `LazyAccountOnboardingSetup`, which Nuxt resolves through the
// component's own auto-import — so that source name is the one mocked.
mockComponent('AccountOnboardingSetup', {
  emits: ['tour', 'done', 'skip'],
  template: `<div class="setup-stub">
    <button class="setup-tour" @click="$emit('tour')">tour</button>
    <button class="setup-done" @click="$emit('done')">done</button>
    <button class="setup-skip" @click="$emit('skip')">skip</button>
  </div>`
})

const SpotlightStub = defineComponent({
  name: 'AccountOnboardingSpotlight',
  props: {
    stop: { type: Object as PropType<TourStop>, required: true },
    index: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    name: { type: String, default: '' },
    accent: { type: String as PropType<string | null>, default: null }
  },
  emits: ['next', 'back', 'skip'],
  setup(props, { emit }) {
    return () => h('div', {
      'class': 'spotlight-stub',
      'data-stop': props.stop.id,
      'data-index': String(props.index),
      'data-total': String(props.total),
      'data-name': props.name,
      'data-accent': props.accent ?? ''
    }, [
      h('button', { class: 'sp-next', onClick: () => emit('next') }, 'next'),
      h('button', { class: 'sp-back', onClick: () => emit('back') }, 'back'),
      h('button', { class: 'sp-skip', onClick: () => emit('skip') }, 'skip'),
    ])
  }
})

const stubs = {
  AccountOnboardingSpotlight: SpotlightStub,
  AccountOnboardingRobot: true
}

const live: VueWrapper[] = []

async function mount(): Promise<VueWrapper> {
  const wrapper = await mountSuspended(OnboardingTour, { global: { stubs } })
  live.push(wrapper as unknown as VueWrapper)
  return wrapper as unknown as VueWrapper
}

/** Move the host into a phase the way the state machine does (never as a prop). */
async function setPhase(wrapper: VueWrapper, phase: OnboardingPhase) {
  onboarding.phase.value = phase
  await wrapper.vm.$nextTick()
  await wrapper.vm.$nextTick()
}

const body = () => document.body
const bodyButton = (text: string): HTMLButtonElement | undefined =>
  ([...body().querySelectorAll('button')] as HTMLButtonElement[])
    .find((b) => (b.textContent ?? '').includes(text))

beforeEach(() => {
  onboarding.seen.value = false
  onboarding.answers.value = emptyAnswers()
  onboarding.phase.value = 'idle'
  stepIndex.value = 0
  onboarding.pendingNewAccount.value = false
  accountCreatedAt.value = '2020-01-01T00:00:00Z'
  bootState.value = 'ready'
  signupBonus.seen.value = false
  signupBonus.open.value = false
  vi.clearAllMocks()
  starter.starterPrompt.mockReturnValue(STARTER_PROMPT)
  starter.createStarterWidget.mockReturnValue('w1')
  dashboards.activeWorkspaceId.value = 'home'
  dashboards.workspaces.value = [{ id: 'home' }, { id: 'examples' }]
  dock.collapsed.value = false
})

afterEach(() => {
  while (live.length) live.pop()!.unmount()
  body().innerHTML = ''
})

describe('OnboardingTour — auto-open', () => {
  it('stays out of the way when nothing is pending', async () => {
    await mount()
    await new Promise((r) => setTimeout(r, 1000))
    expect(onboarding.start).not.toHaveBeenCalled()
    expect(body().querySelector('.ob-backdrop')).toBeNull()
  })

  it('greets a genuinely new account once the workspace has painted', async () => {
    onboarding.pendingNewAccount.value = true
    await mount()
    await vi.waitFor(() => expect(onboarding.start).toHaveBeenCalledTimes(1), { timeout: 3000 })
  })

  // The confirmation link opens a fresh tab: no signup ran there, so no flag.
  it('greets a just-created account even when this tab never ran the signup', async () => {
    accountCreatedAt.value = new Date().toISOString()
    await mount()
    await vi.waitFor(() => expect(onboarding.start).toHaveBeenCalledTimes(1), { timeout: 3000 })
    expect(onboarding.markNewAccount).toHaveBeenCalledTimes(1)
  })

  it('leaves an old account that never saw the tour alone', async () => {
    await mount()
    await new Promise((r) => setTimeout(r, 1000))
    expect(onboarding.markNewAccount).not.toHaveBeenCalled()
    expect(onboarding.start).not.toHaveBeenCalled()
  })

  it('waits for boot to settle before greeting', async () => {
    bootState.value = 'hydrating'
    onboarding.pendingNewAccount.value = true
    const wrapper = await mount()
    await new Promise((r) => setTimeout(r, 1000))
    expect(onboarding.start).not.toHaveBeenCalled()

    bootState.value = 'ready'
    await wrapper.vm.$nextTick()
    await vi.waitFor(() => expect(onboarding.start).toHaveBeenCalledTimes(1), { timeout: 3000 })
  })

  it('never interrupts an account that has already seen it', async () => {
    onboarding.pendingNewAccount.value = true
    onboarding.seen.value = true
    await mount()
    await new Promise((r) => setTimeout(r, 1000))
    expect(onboarding.start).not.toHaveBeenCalled()
  })

  // The examples follow the user's picks now: seeding at boot would hand every new
  // account the default categories before they were asked what they want.
  it('does not seed any examples just because a new account booted', async () => {
    onboarding.pendingNewAccount.value = true
    await mount()
    await new Promise((r) => setTimeout(r, 1000))
    expect(seedStarterPack).not.toHaveBeenCalled()
  })
})

describe('OnboardingTour — act 1, the setup', () => {
  it('teleports the setup onto a backdrop', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'setup')
    await vi.waitFor(() => expect(body().querySelector('.ob-backdrop .setup-stub')).not.toBeNull())
  })

  it('hands over to the tour when the setup asks for it', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'setup')
    await vi.waitFor(() => expect(body().querySelector('.setup-tour')).not.toBeNull())
    ;(body().querySelector('.setup-tour') as HTMLButtonElement).click()
    expect(onboarding.beginTour).toHaveBeenCalledTimes(1)
  })

  it('finishing the setup without the tour closes for good, seeding nothing more', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'setup')
    await vi.waitFor(() => expect(body().querySelector('.setup-done')).not.toBeNull())
    ;(body().querySelector('.setup-done') as HTMLButtonElement).click()
    expect(stage.restore).toHaveBeenCalledTimes(1)
    expect(onboarding.dismiss).toHaveBeenCalledTimes(1)
    // The setup already built (or deliberately skipped) what the user picked.
    expect(seedStarterPack).not.toHaveBeenCalled()
  })

  it('skipping the setup still leaves the default examples, then closes for good', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'setup')
    await vi.waitFor(() => expect(body().querySelector('.setup-skip')).not.toBeNull())
    ;(body().querySelector('.setup-skip') as HTMLButtonElement).click()
    // No options: the gated, unattended path — once per account, untouched layout only.
    expect(seedStarterPack).toHaveBeenCalledWith()
    expect(stage.restore).toHaveBeenCalledTimes(1)
    expect(onboarding.dismiss).toHaveBeenCalledTimes(1)
  })
})

describe('OnboardingTour — act 2, the walkthrough', () => {
  it('snapshots the chrome and clears the stage explicitly on entry', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    expect(stage.snapshot).toHaveBeenCalledTimes(1)
    // The first stop has no panel, so the per-stop watcher never fires — without
    // this explicit close, whatever the user had open would cover the canvas the
    // robot is describing.
    expect(stage.closeAll).toHaveBeenCalledTimes(1)
    expect(stage.showOnly).not.toHaveBeenCalled()
  })

  it('hands the current stop, its position and the greeting name to the spotlight', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    const sp = wrapper.find('.spotlight-stub')
    expect(sp.attributes('data-stop')).toBe(TOUR_STOPS[0]!.id)
    expect(sp.attributes('data-index')).toBe('0')
    expect(sp.attributes('data-total')).toBe(String(TOUR_STOPS.length))
    // No name was given, so the robot uses the friendly fallback.
    expect(sp.attributes('data-name')).toBe('friend')
  })

  it('greets by name and paints in the accent the user chose', async () => {
    onboarding.answers.value = { ...emptyAnswers(), name: 'Ada', color: '#10b981' }
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    const sp = wrapper.find('.spotlight-stub')
    expect(sp.attributes('data-name')).toBe('Ada')
    expect(sp.attributes('data-accent')).toBe('#10b981')
  })

  it('unfolds a folded dock for the toolbar stop and folds it back after', async () => {
    dock.collapsed.value = true
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')

    stepIndex.value = TOUR_STOPS.findIndex((s) => s.id === 'toolbar')
    await wrapper.vm.$nextTick()
    expect(dock.hold).toHaveBeenLastCalledWith(true)
    expect(dock.collapsed.value).toBe(false)

    stepIndex.value += 1
    await wrapper.vm.$nextTick()
    expect(dock.hold).toHaveBeenLastCalledWith(false)
    expect(dock.collapsed.value).toBe(true)
  })

  it('leaves an open dock open after the toolbar stop', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    stepIndex.value = TOUR_STOPS.findIndex((s) => s.id === 'toolbar')
    await wrapper.vm.$nextTick()
    await setPhase(wrapper, 'finale')
    expect(dock.hold).toHaveBeenLastCalledWith(false)
    expect(dock.minimize).not.toHaveBeenCalled()
  })

  it('opens each stop\'s panel as the robot arrives', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')

    const library = TOUR_STOPS.findIndex((s) => s.panel === 'library')
    stepIndex.value = library
    await wrapper.vm.$nextTick()
    expect(stage.showOnly).toHaveBeenLastCalledWith('library')

    const copilot = TOUR_STOPS.findIndex((s) => s.panel === 'copilot')
    stepIndex.value = copilot
    await wrapper.vm.$nextTick()
    expect(stage.showOnly).toHaveBeenLastCalledWith('copilot')
  })

  it('opens Settings on its Themes tab for the themes stop', async () => {
    // Themes is a Settings tab now (2026-11-01), so the stop names both.
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')

    stepIndex.value = TOUR_STOPS.findIndex((s) => s.id === 'themes')
    await wrapper.vm.$nextTick()
    expect(stage.showOnly).toHaveBeenLastCalledWith('settings', 'themes')
  })

  it('opens Widgets on its Marketplace tab for the marketplace stop', async () => {
    // Marketplace is a Widgets tab now (2026-12-06), so the stop names both.
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')

    stepIndex.value = TOUR_STOPS.findIndex((s) => s.id === 'marketplace')
    await wrapper.vm.$nextTick()
    expect(stage.showOnly).toHaveBeenLastCalledWith('library', 'marketplace')
  })

  it('wires the spotlight\'s navigation back to the state machine', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    await wrapper.find('.sp-next').trigger('click')
    expect(onboarding.nextStop).toHaveBeenCalledTimes(1)
    await wrapper.find('.sp-back').trigger('click')
    expect(onboarding.prevStop).toHaveBeenCalledTimes(1)
  })

  it('skipping mid-tour puts the panels back and closes for good', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    await wrapper.find('.sp-skip').trigger('click')
    expect(stage.restore).toHaveBeenCalledTimes(1)
    expect(onboarding.dismiss).toHaveBeenCalledTimes(1)
  })

  it('leaving the tour for anywhere but the send-off restores the chrome', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    stage.restore.mockClear()
    await setPhase(wrapper, 'idle')
    expect(stage.restore).toHaveBeenCalledTimes(1)
  })

  it('the send-off keeps the stage clear instead of restoring behind itself', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    stage.restore.mockClear()
    stage.closeAll.mockClear()
    await setPhase(wrapper, 'finale')
    expect(stage.closeAll).toHaveBeenCalledTimes(1)
    expect(stage.restore).not.toHaveBeenCalled()
  })

  it('an unmount mid-tour is not allowed to strand the panels', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'tour')
    stage.restore.mockClear()
    live.pop()
    wrapper.unmount()
    expect(stage.restore).toHaveBeenCalledTimes(1)
  })
})

describe('OnboardingTour — act 3, the send-off', () => {
  it('shows the verbatim prompt it would write, and both ways out', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'finale')
    const text = body().textContent ?? ''
    expect(text).toContain("You're all set, friend")
    expect(text).toContain('YOUR FIRST WIDGET')
    expect(text).toContain(STARTER_PROMPT)
    expect(bodyButton('Build this for me')).toBeTruthy()
    expect(bodyButton('Take me to my canvas')).toBeTruthy()
  })

  it('lists what the interview actually applied, without repeating the app language', async () => {
    onboarding.answers.value = {
      name: 'Ada',
      color: '#10b981',
      countryCode: 'ES',
      locale: 'en',
      spoken: ['en', 'es'],
      picks: { library: 'feeds' }
    }
    const wrapper = await mount()
    await setPhase(wrapper, 'finale')
    const text = body().textContent ?? ''
    expect(text).toContain('Ada')
    expect(text).toContain('#10B981')
    expect(text).toContain('Spain')
    expect(text).toContain('English')
    // 'en' is already the app locale chip — only the OTHER spoken language repeats.
    expect(text).toContain('Spanish')
    expect((text.match(/English/g) ?? []).length).toBe(1)
  })

  it('renders no summary list when the interview collected nothing', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'finale')
    expect(body().querySelector('.ob-applied')).toBeNull()
  })

  it('builds the first widget from the user\'s own picks, then gets out of the way', async () => {
    onboarding.answers.value = {
      ...emptyAnswers(),
      picks: { library: 'feeds', connections: 'stocks' },
      categories: ['games', 'health']
    }
    const wrapper = await mount()
    await setPhase(wrapper, 'finale')
    bodyButton('Build this for me')!.click()
    await wrapper.vm.$nextTick()

    expect(starter.createStarterWidget).toHaveBeenCalledWith(
      { library: 'feeds', connections: 'stocks' },
      ['games', 'health']
    )
    expect(stage.restore).toHaveBeenCalledTimes(1)
    expect(onboarding.dismiss).toHaveBeenCalledTimes(1)
  })

  it('builds it on the workspace the user started on, not over their examples', async () => {
    const wrapper = await mount()
    // The setup opens on the user's own workspace, then lands them on the examples.
    await setPhase(wrapper, 'setup')
    dashboards.activeWorkspaceId.value = 'examples'
    await setPhase(wrapper, 'finale')

    starter.createStarterWidget.mockImplementation(() => {
      // Asserted at the moment of building: the home workspace is already active.
      expect(dashboards.activeWorkspaceId.value).toBe('home')
      return 'w1'
    })
    bodyButton('Build this for me')!.click()
    await wrapper.vm.$nextTick()

    expect(dashboards.setActiveWorkspace).toHaveBeenCalledWith('home')
    expect(starter.createStarterWidget).toHaveBeenCalledTimes(1)
  })

  it('the plain exit closes without building anything', async () => {
    const wrapper = await mount()
    await setPhase(wrapper, 'finale')
    bodyButton('Take me to my canvas')!.click()
    await wrapper.vm.$nextTick()

    expect(starter.createStarterWidget).not.toHaveBeenCalled()
    expect(stage.restore).toHaveBeenCalledTimes(1)
    expect(onboarding.dismiss).toHaveBeenCalledTimes(1)
  })

  it('offers the signup-credit celebration when a new account finishes the send-off', async () => {
    onboarding.pendingNewAccount.value = true
    // dismiss() is mocked — clear the pending flag the way the real one does so
    // we prove the host captured it BEFORE calling dismiss.
    onboarding.dismiss.mockImplementation(() => {
      onboarding.pendingNewAccount.value = false
      onboarding.phase.value = 'idle'
    })
    const wrapper = await mount()
    await setPhase(wrapper, 'finale')
    bodyButton('Take me to my canvas')!.click()
    await wrapper.vm.$nextTick()

    expect(signupBonus.offer).toHaveBeenCalledTimes(1)
  })

  it('does not celebrate a Settings → replay (pendingNewAccount is false)', async () => {
    onboarding.pendingNewAccount.value = false
    const wrapper = await mount()
    await setPhase(wrapper, 'finale')
    bodyButton('Take me to my canvas')!.click()
    await wrapper.vm.$nextTick()

    expect(signupBonus.offer).not.toHaveBeenCalled()
  })
})
