// The two-section search result list (people, then posts). It is the surface a
// search lands on, so the states it has to get right are the ones with no data:
// a first query in flight shows skeletons, a query that returned nothing shows
// the caller's empty line, and a slow refinement over existing results must NOT
// blank the list back to skeletons. On the people rows the promises are: a person
// with no handle is not a link, "you" is never offered a follow button, and a
// nameless profile still renders as somebody.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import CommunitySearchResults from '~/components/community/CommunitySearchResults.vue'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'
import type { CommunityFeedItem } from '~/types/profileFeed'

const openCommunityProfile = vi.fn((username: string | null | undefined) => username)

mockNuxtImport('useCommunity', () => () => ({ openCommunityProfile }))

beforeEach(() => {
  openCommunityProfile.mockClear()
})

function person(over: Partial<CommunityPerson> = {}): CommunityPerson {
  return {
    id: 'person-1',
    username: 'ada',
    display_name: 'Ada Lovelace',
    avatar_url: null,
    following: false,
    relation: null,
    ...over
  }
}

function post(id: string, over: Partial<CommunityFeedItem> = {}): CommunityFeedItem {
  return {
    id,
    profile_id: `author-${id}`,
    body: `post ${id}`,
    kind: 'text',
    artifact: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    like_count: 0,
    comment_count: 0,
    install_count: 0,
    author_username: 'grace',
    author_display_name: 'Grace Hopper',
    author_avatar_url: null,
    author_country_code: null,
    author_accent_color: null,
    author_profile_theme: null,
    liked_by_viewer: false,
    following_author: false,
    media: [],
    ...over
  } as unknown as CommunityFeedItem
}

const mount = (props: {
  people?: CommunityPerson[]
  posts?: CommunityFeedItem[]
  loading?: boolean
  emptyText?: string
}): Promise<VueWrapper> =>
  mountSuspended(CommunitySearchResults, {
    props: {
      people: props.people ?? [],
      posts: props.posts ?? [],
      loading: props.loading ?? false,
      emptyText: props.emptyText ?? 'No people or posts match your search.'
    }
  }) as unknown as Promise<VueWrapper>

const button = (wrapper: VueWrapper, label: string) =>
  wrapper.findAll('button').find((b) => b.text().trim() === label)

describe('CommunitySearchResults — the states with no data', () => {
  it('shows skeletons, not an empty message, while the first query runs', async () => {
    const wrapper = await mount({ loading: true })
    expect(wrapper.findAll('.animate-pulse').length).toBeGreaterThan(0)
    expect(wrapper.text()).not.toContain('No people or posts match')
  })

  it('keeps showing results while a refinement is still loading', async () => {
    const wrapper = await mount({ people: [person()], loading: true })
    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(wrapper.findAll('.animate-pulse')).toHaveLength(0)
  })

  it('shows the caller-supplied empty line when a finished query found nothing', async () => {
    const wrapper = await mount({ emptyText: 'No posts match your search.' })
    expect(wrapper.text()).toContain('No posts match your search.')
    expect(wrapper.findAll('.animate-pulse')).toHaveLength(0)
  })
})

describe('CommunitySearchResults — people rows', () => {
  it('renders the name, the handle and the relation badge', async () => {
    const wrapper = await mount({ people: [person({ relation: 'friend' })] })
    expect(wrapper.text()).toContain('People')
    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(wrapper.text()).toContain('@ada')
    expect(wrapper.text()).toContain('Friend')
  })

  it('opens the profile when the row is clicked', async () => {
    const wrapper = await mount({ people: [person()] })
    const row = wrapper.findAll('button').find((b) => b.text().includes('@ada'))!
    await row.trigger('click')
    expect(openCommunityProfile).toHaveBeenCalledWith('ada')
  })

  it('is not a link when there is no handle to open', async () => {
    const wrapper = await mount({ people: [person({ username: null })] })
    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(wrapper.text()).not.toContain('@')
    // Only the follow button remains clickable on that row.
    expect(wrapper.findAll('button').map((b) => b.text().trim())).toEqual(['Follow'])
  })

  it('still names a profile that has neither display name nor handle', async () => {
    const wrapper = await mount({ people: [person({ username: null, display_name: null })] })
    expect(wrapper.text()).toContain('Nexow user')
  })

  it('offers Follow, and asks the parent to do it', async () => {
    const target = person()
    const wrapper = await mount({ people: [target] })
    const follow = button(wrapper, 'Follow')!
    expect(follow).toBeTruthy()
    await follow.trigger('click')
    expect(wrapper.emitted('followPerson')).toEqual([[target]])
    // Controlled: the label only flips when the parent updates the person.
    expect(button(wrapper, 'Following')).toBeUndefined()
  })

  it('reads Following for someone already followed', async () => {
    const wrapper = await mount({ people: [person({ following: true })] })
    expect(button(wrapper, 'Following')).toBeTruthy()
    expect(button(wrapper, 'Follow')).toBeUndefined()
  })

  it('never offers to follow yourself', async () => {
    const wrapper = await mount({ people: [person({ relation: 'self' })] })
    expect(wrapper.text()).toContain('You')
    expect(button(wrapper, 'Follow')).toBeUndefined()
    expect(button(wrapper, 'Following')).toBeUndefined()
  })

  it('shows an unrelated profile without a relation badge', async () => {
    const wrapper = await mount({ people: [person({ relation: null })] })
    for (const label of ['You', 'Friend', 'Follower']) {
      expect(wrapper.text()).not.toContain(label)
    }
  })
})

describe('CommunitySearchResults — post rows', () => {
  it('renders a card per matching post', async () => {
    const wrapper = await mount({ posts: [post('a'), post('b')] })
    expect(wrapper.findAll('article')).toHaveLength(2)
    expect(wrapper.text()).toContain('post a')
    expect(wrapper.text()).toContain('Grace Hopper')
  })

  it('only heads the posts section when people are above it', async () => {
    const postsOnly = await mount({ posts: [post('a')] })
    expect(postsOnly.text()).not.toContain('Posts')

    const both = await mount({ people: [person()], posts: [post('a')] })
    expect(both.text()).toContain('People')
    expect(both.text()).toContain('Posts')
  })

  it('passes a follow from a post card up to the parent', async () => {
    const item = post('a')
    const wrapper = await mount({ posts: [item] })
    const follow = wrapper.findAll('button').find((b) => b.text().trim() === 'Follow')!
    await follow.trigger('click')
    expect(wrapper.emitted('followPost')).toEqual([[item]])
  })

  it('names an author with no display name by their handle', async () => {
    const wrapper = await mount({
      posts: [post('a', { author_display_name: null })]
    })
    expect(wrapper.text()).toContain('grace')
  })
})
