// The live row under a listing. It shows two different KINDS of fact side by side
// and must not flatten one into the other: the counts are persisted history that
// accumulated over weeks, presence is "someone is reading this with you right
// now". Presence therefore renders as faces you can click through to rather than
// as a third number, and it disappears entirely when nobody else is here — a
// "0 viewing" pill is a worse answer than no pill.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AssetLiveRow from '~/components/marketplace/AssetLiveRow.vue'

interface Viewer { userId: string, username: string | null, avatar: string | null }

interface SocialState {
  viewCount: Ref<number>
  installCount: Ref<number>
  otherViewers: Ref<Viewer[]>
  seen: string[]
}

const { state } = vi.hoisted(() => ({ state: { seen: [] } as unknown as SocialState }))
state.viewCount = ref(0)
state.installCount = ref(0)
state.otherViewers = ref<Viewer[]>([])

vi.mock('~/composables/marketplace/useAssetSocial', () => ({
  useAssetSocial: (id: () => string | null) => {
    state.seen.push(String(id()))
    return {
      viewCount: state.viewCount,
      installCount: state.installCount,
      otherViewers: state.otherViewers
    }
  }
}))

const viewer = (n: number): Viewer => ({
  userId: `u${n}`,
  username: `person${n}`,
  avatar: null
})

beforeEach(() => {
  state.viewCount.value = 0
  state.installCount.value = 0
  state.otherViewers.value = []
  state.seen = []
})

const mount = (assetId: string | null = 'asset-1') =>
  mountSuspended(AssetLiveRow, { props: { assetId } })

const faces = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('.asset-live-face')
const presence = (w: Awaited<ReturnType<typeof mount>>) => w.find('.asset-live-presence')
const stats = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('.asset-live-stat')

describe('AssetLiveRow', () => {
  it('shows views and installs', async () => {
    state.viewCount.value = 42
    state.installCount.value = 7
    const wrapper = await mount()

    expect(stats(wrapper)[0]!.text()).toBe('42')
    expect(stats(wrapper)[1]!.text()).toBe('7')
  })

  it('subscribes to the asset it was given', async () => {
    await mount('asset-9')

    expect(state.seen).toContain('asset-9')
  })

  // A card can render before its asset id resolves; the row still has to mount.
  it('survives a null asset', async () => {
    const wrapper = await mount(null)

    expect(stats(wrapper)).toHaveLength(2)
  })

  describe('compacting the counts', () => {
    // Four digits of installs would push the row onto a second line on a card.
    //
    // These are compactCount's numbers, not a local variant: this row and the
    // catalogue card show the same listing, and a page reading "2.5m" beside a
    // card reading "2.5M" looks like two different figures.
    it.each([
      [0, '0'],
      [999, '999'],
      [1000, '1k'],
      [1500, '1.5k'],
      [9949, '9.9k'],
      [10_000, '10k'],
      [12_400, '12k'],
      [999_999, '1000k'],
      [1_000_000, '1M'],
      [2_500_000, '2.5M']
    ])('renders %i as %s', async (value, expected) => {
      state.viewCount.value = value
      const wrapper = await mount()

      expect(stats(wrapper)[0]!.text()).toBe(expected)
    })

    // "1.0k" reads as spurious precision; the trailing zero is dropped.
    it('never prints a trailing .0', async () => {
      state.viewCount.value = 2000
      const wrapper = await mount()

      expect(stats(wrapper)[0]!.text()).toBe('2k')
    })
  })

  describe('presence', () => {
    // Nobody else here is not a fact worth a pill.
    it('shows nothing when nobody else is reading', async () => {
      const wrapper = await mount()

      expect(presence(wrapper).exists()).toBe(false)
    })

    // Faces, not a number: three avatars are three people you can click through to.
    it('shows a face per viewer, with a live dot', async () => {
      state.otherViewers.value = [viewer(1), viewer(2), viewer(3)]
      const wrapper = await mount()

      expect(faces(wrapper)).toHaveLength(3)
      expect(wrapper.find('.asset-live-dot').exists()).toBe(true)
    })

    // A popular listing would otherwise push the counts off the card.
    it('caps the faces and counts the rest', async () => {
      state.otherViewers.value = Array.from({ length: 9 }, (_, i) => viewer(i))
      const wrapper = await mount()

      expect(faces(wrapper)).toHaveLength(4)
      expect(wrapper.find('.asset-live-more').text()).toBe('+5')
    })

    it('shows no overflow chip when everyone fits', async () => {
      state.otherViewers.value = [viewer(1), viewer(2), viewer(3), viewer(4)]
      const wrapper = await mount()

      expect(faces(wrapper)).toHaveLength(4)
      expect(wrapper.find('.asset-live-more').exists()).toBe(false)
    })

    // The tooltip carries the real number even when the faces are capped.
    it('names the true count in the tooltip', async () => {
      state.otherViewers.value = Array.from({ length: 9 }, (_, i) => viewer(i))
      const wrapper = await mount()
      const tooltips = wrapper.findAllComponents({ name: 'UTooltip' })

      expect(tooltips.at(-1)!.props('text')).toContain('9')
    })

    it('labels each face with whose it is', async () => {
      state.otherViewers.value = [viewer(1)]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'UAvatar' }).props('alt')).toBe('person1')
    })

    // Presence changes constantly; the row follows rather than freezing on mount.
    it('follows people arriving and leaving', async () => {
      const wrapper = await mount()

      state.otherViewers.value = [viewer(1)]
      await wrapper.vm.$nextTick()
      expect(faces(wrapper)).toHaveLength(1)

      state.otherViewers.value = []
      await wrapper.vm.$nextTick()
      expect(presence(wrapper).exists()).toBe(false)
    })
  })

  // The counts are historical and the pill is live — drawn the same, the green
  // dot would read as decoration on a total.
  it('draws presence differently from the historical totals', async () => {
    state.otherViewers.value = [viewer(1)]
    const wrapper = await mount()

    expect(presence(wrapper).classes()).not.toContain('asset-live-stat')
    expect(stats(wrapper)).toHaveLength(2)
  })
})
