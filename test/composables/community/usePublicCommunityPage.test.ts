// The public community pages are a way IN. Someone already signed in is taken to the
// Community panel on their canvas — maximized, on the place the page showed, with
// what narrowed the feed carried along.

import { describe, it, expect } from 'vitest'
import { communityPanelTarget } from '~/composables/community/usePublicCommunityPage'

describe('communityPanelTarget', () => {
  it('sends the timeline page to Home, maximized', () => {
    expect(communityPanelTarget('home')).toEqual({ path: '/', query: { community: 'home', full: 'community' } })
  })

  it('sends the mosaic page to Explore, maximized', () => {
    expect(communityPanelTarget('explore')).toEqual({ path: '/', query: { community: 'explore', full: 'community' } })
  })

  it('carries the view, the category and the open post of the mosaic', () => {
    expect(communityPanelTarget('explore', { view: 'reels', category: 'news', post: 'p1', utm: 'x' }))
      .toEqual({ path: '/', query: { community: 'explore', full: 'community', view: 'reels', category: 'news', post: 'p1' } })
  })

  it('does not carry mosaic state to the timeline', () => {
    expect(communityPanelTarget('home', { view: 'reels' })).toEqual({ path: '/', query: { community: 'home', full: 'community' } })
  })

  // An empty feed's "find people" sent the reader to /community?focus=search.
  it('opens the search when the link asked for it', () => {
    expect(communityPanelTarget('explore', { focus: 'search' }))
      .toEqual({ path: '/', query: { community: 'search', full: 'community' } })
  })
})
