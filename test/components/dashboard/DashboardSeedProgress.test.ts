// The two halves of the "Add screens" loader as the canvas draws them.
//
// The centred card has to be there for the whole build and say what is on its way;
// the skeletons have to sit exactly where the boxes will, only for widgets the screen
// really holds, and go when the box reports its mount. Both read the shared run state
// (useExampleSeedProgress), driven here the way the seeder and the boxes drive it.

import { describe, it, expect, beforeEach } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DashboardSeedProgress from '~/components/dashboard/DashboardSeedProgress.vue'
import DashboardSeedSkeletons from '~/components/dashboard/DashboardSeedSkeletons.vue'
import { provideCanvasContext } from '~/composables/widgets/useCanvasContext'
import { useExampleSeedProgress } from '~/composables/account/useExampleSeedProgress'
import { idleSeedProgress } from '~/onboarding/exampleSeedProgress'
import type { PlannedWorkspace } from '~/onboarding/templateCategories'
import type { Widget } from '~/composables/widgets/useDashboards'

const plan: PlannedWorkspace[] = [
  { id: 'crypto', icon: 'i', screens: [{ key: 'predictions', categoryId: 'predictions', part: 1, parts: 1, slugs: ['a', 'b'] }] },
  { id: 'focus', icon: 'i', screens: [{ key: 'journal', categoryId: 'journal', part: 1, parts: 1, slugs: ['c'] }] }
]

const widgets: Widget[] = [
  { id: 'w1', title: 'One', fx: 0, fy: 0, fw: 0.5, fh: 1 },
  { id: 'w2', title: 'Two', fx: 0.5, fy: 0, fw: 0.5, fh: 1 }
]

/** DashboardSeedSkeletons inside a measured 1000×600 canvas. */
const Canvas = defineComponent({
  props: { widgets: { type: Array as () => Widget[], required: true } },
  setup(props) {
    provideCanvasContext({
      size: ref({ w: 1000, h: 600 }),
      contentSize: ref({ w: 1000, h: 600 }),
      allowXScroll: ref(false),
      allowYScroll: ref(false),
      topLevelItems: ref([]),
      reflow: ref(false),
      reflowRects: ref(new Map()),
      zoom: ref(1),
      view: ref({ x: 0, y: 0, w: 1000, h: 600 }),
      toContentPoint: () => null,
      edgeAutoScroll: () => false
    })
    return () => h(DashboardSeedSkeletons, { widgets: props.widgets })
  }
})

beforeEach(() => {
  useExampleSeedProgress().progress.value = idleSeedProgress()
})

describe('DashboardSeedProgress', () => {
  it('shows nothing when no run is in flight', async () => {
    const w = await mountSuspended(DashboardSeedProgress)
    expect(w.find('[data-seed-progress]').exists()).toBe(false)
  })

  it('shows the screens and widgets still to come, and counts down as workspaces land', async () => {
    const seed = useExampleSeedProgress()
    seed.begin(plan)
    const w = await mountSuspended(DashboardSeedProgress)
    const card = w.find('[data-seed-progress] [role="status"]')
    expect(card.text()).toBe('Adding 2 screens · 3 widgets…')

    seed.settleWorkspace(plan[0]!, [{ widgets: [{ id: 'w1' }, { id: 'w2' }] }])
    await w.vm.$nextTick()
    expect(card.text()).toBe('Adding 1 screen · 1 widgets…')
  })

  it('goes away when the run ends, failed or not', async () => {
    const seed = useExampleSeedProgress()
    seed.begin(plan)
    const w = await mountSuspended(DashboardSeedProgress)
    expect(w.find('[data-seed-progress]').exists()).toBe(true)
    seed.end()
    await w.vm.$nextTick()
    expect(w.find('[data-seed-progress]').exists()).toBe(false)
  })
})

describe('DashboardSeedSkeletons', () => {
  it('draws nothing on a screen with no example waiting', async () => {
    const w = await mountSuspended(Canvas, { props: { widgets } })
    expect(w.find('[data-seed-skeletons]').exists()).toBe(false)
  })

  it('puts a skeleton at each waiting widget slot and drops it when that box mounts', async () => {
    const seed = useExampleSeedProgress()
    seed.begin(plan)
    seed.settleWorkspace(plan[0]!, [{ widgets: [{ id: 'w1' }, { id: 'w2' }] }])
    const w = await mountSuspended(Canvas, { props: { widgets } })

    const second = w.find('[data-seed-skeleton="w2"]')
    expect(w.findAll('[data-seed-skeleton]')).toHaveLength(2)
    expect(second.attributes('style')).toContain('left: 500px')
    expect(second.attributes('style')).toContain('width: 500px')
    expect(second.attributes('style')).toContain('height: 600px')

    // The run ending is NOT what clears them: only the boxes mounting does.
    seed.end()
    await w.vm.$nextTick()
    expect(w.findAll('[data-seed-skeleton]')).toHaveLength(2)

    seed.markMounted('w1')
    await w.vm.$nextTick()
    expect(w.findAll('[data-seed-skeleton]').map((el) => el.attributes('data-seed-skeleton'))).toEqual(['w2'])

    seed.markMounted('w2')
    await w.vm.$nextTick()
    expect(w.find('[data-seed-skeletons]').exists()).toBe(false)
  })

  it('leaves no skeleton for a waiting widget the screen no longer holds', async () => {
    const seed = useExampleSeedProgress()
    seed.begin(plan)
    seed.settleWorkspace(plan[0]!, [{ widgets: [{ id: 'w1' }, { id: 'w2' }] }])
    const w = await mountSuspended(Canvas, { props: { widgets } })
    expect(w.findAll('[data-seed-skeleton]')).toHaveLength(2)

    // The workspace is undone: its widgets leave the screen, their ids are still queued.
    await w.setProps({ widgets: [] })
    expect(w.find('[data-seed-skeletons]').exists()).toBe(false)
  })
})
