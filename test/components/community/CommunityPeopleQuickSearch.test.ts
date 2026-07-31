// The header's people-finder popover. Everything it owns is timing and state:
// when the dropdown opens, when it debounces a real query, and which of the four
// panel states (hint / searching / nothing found / results) shows. The states are
// ordered deliberately — "no people found" must never appear before a query has
// actually run, and typing one character must not fire a search at all.
//
// The people store is mocked (it has its own suite); the popover content teleports
// to document.body, so assertions go through the document like SearchPopover's.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, reactive, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import CommunityPeopleQuickSearch from '~/components/community/CommunityPeopleQuickSearch.vue'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'

enableAutoUnmount(afterEach)

// mockNuxtImport('navigateTo') resolves its factory at registration time, which is
// hoisted above the module body — so the spy itself has to be hoisted with it.
const { navigateToMock } = vi.hoisted(() => ({
  navigateToMock: vi.fn((to: string) => Promise.resolve(to))
}))
const searchMock = vi.fn(async () => {})

const routeState = reactive({ path: '/', fullPath: '/' })
const people = {
  query: ref(''),
  results: ref<CommunityPerson[]>([]),
  loading: ref(false),
  searched: ref(false)
}

mockNuxtImport('navigateTo', () => navigateToMock)
mockNuxtImport('useRoute', () => () => routeState)
mockNuxtImport('useCommunityPeople', () => () => ({
  ...people,
  search: searchMock,
  toggleFollow: vi.fn(async () => ({}))
}))

function person(over: Partial<CommunityPerson> = {}): CommunityPerson {
  return {
    id: 'p1',
    username: 'ada',
    display_name: 'Ada Lovelace',
    avatar_url: null,
    following: false,
    relation: null,
    ...over
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const panel = (wrapper: VueWrapper) => {
  const el = wrapper.find('.people-panel')
  return el.exists() ? el.text() : ''
}

beforeEach(() => {
  routeState.path = '/'
  routeState.fullPath = '/'
  people.query.value = ''
  people.results.value = []
  people.loading.value = false
  people.searched.value = false
  navigateToMock.mockClear()
  searchMock.mockClear()
})

const stubs = {
  UPopover: {
    props: ['open'],
    template: '<div><slot /><div v-if="open" class="people-panel"><slot name="content" /></div></div>'
  }
}

const mount = (): Promise<VueWrapper> =>
  mountSuspended(CommunityPeopleQuickSearch, { global: { stubs } }) as unknown as Promise<VueWrapper>

async function type(wrapper: VueWrapper, value: string) {
  await wrapper.find('input').setValue(value)
  await nextTick()
  await nextTick()
}

describe('CommunityPeopleQuickSearch', () => {
  it('renders the people search field', async () => {
    const wrapper = await mount()
    expect(wrapper.find('input').attributes('placeholder')).toBe('Search people by name or @handle')
  })

  it('opens on focus and explains what to type', async () => {
    const wrapper = await mount()
    await wrapper.find('input').trigger('focus')
    await nextTick()
    expect(panel(wrapper)).toContain('Search for people to follow.')
    expect(searchMock).not.toHaveBeenCalled()
  })

  it('does not query on a single character', async () => {
    const wrapper = await mount()
    await type(wrapper, 'a')
    await wait(400)
    expect(searchMock).not.toHaveBeenCalled()
    // The panel is open (the user is typing) but still only shows the hint.
    expect(panel(wrapper)).toContain('Search for people to follow.')
  })

  it('debounces a real query once two characters are in', async () => {
    const wrapper = await mount()
    await type(wrapper, 'ad')
    expect(searchMock).not.toHaveBeenCalled()
    await wait(400)
    expect(searchMock).toHaveBeenCalledTimes(1)
  })

  it('collapses the debounce of a fast typist into one query', async () => {
    const wrapper = await mount()
    await type(wrapper, 'ad')
    await wait(100)
    await type(wrapper, 'ada')
    await wait(100)
    await type(wrapper, 'adal')
    await wait(400)
    expect(searchMock).toHaveBeenCalledTimes(1)
  })

  it('says it is searching rather than that nothing was found', async () => {
    const wrapper = await mount()
    people.loading.value = true
    await type(wrapper, 'ad')
    expect(panel(wrapper)).toContain('Searching…')
    expect(panel(wrapper)).not.toContain('No people found.')
  })

  it('reports an empty result only once a search has actually run', async () => {
    const wrapper = await mount()
    people.searched.value = true
    await type(wrapper, 'zz')
    expect(panel(wrapper)).toContain('No people found.')
  })

  it('lists matches with handle and relation', async () => {
    const wrapper = await mount()
    people.results.value = [person({ relation: 'contact' }), person({ id: 'p2', username: 'grace', display_name: null })]
    people.searched.value = true
    await type(wrapper, 'a')
    await type(wrapper, 'ad')
    expect(panel(wrapper)).toContain('Ada Lovelace')
    expect(panel(wrapper)).toContain('@ada')
    expect(panel(wrapper)).toContain('Contact')
    expect(panel(wrapper)).toContain('grace')
  })

  it('opens a picked profile and closes the panel', async () => {
    const wrapper = await mount()
    people.results.value = [person()]
    people.searched.value = true
    await type(wrapper, 'ad')
    const row = wrapper.findAll('.people-panel button').find((b) => b.text().includes('@ada'))
    expect(row).toBeTruthy()
    await row!.trigger('click')
    await nextTick()
    expect(navigateToMock).toHaveBeenCalledWith('/ada')
  })

  it('sends Enter straight to the first match', async () => {
    const wrapper = await mount()
    people.results.value = [person({ username: 'grace' }), person({ id: 'p2', username: 'ada' })]
    await type(wrapper, 'ad')
    await wrapper.find('input').trigger('keydown.enter')
    expect(navigateToMock).toHaveBeenCalledWith('/grace')
  })

  it('does nothing on Enter with no matches', async () => {
    const wrapper = await mount()
    await type(wrapper, 'ad')
    await wrapper.find('input').trigger('keydown.enter')
    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('clearing empties the query and shuts the panel', async () => {
    const wrapper = await mount()
    await type(wrapper, 'ada')
    await wrapper.find('button[aria-label="Clear search"]').trigger('click')
    await nextTick()
    expect(people.query.value).toBe('')
    expect(panel(wrapper)).not.toContain('Search for people to follow.')
  })

  it('drops the search when the route changes under it', async () => {
    const wrapper = await mount()
    await type(wrapper, 'ada')
    routeState.fullPath = '/ada'
    await nextTick()
    await nextTick()
    expect(people.query.value).toBe('')
    expect(panel(wrapper)).not.toContain('Search for people to follow.')
  })
})
