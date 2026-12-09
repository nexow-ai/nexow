// The panels used to be pages too (/settings/themes). Those addresses are in
// bookmarks and chats: each must still lead to the same panel, on the same tab —
// maximized on the canvas, which is what replaced the page.

import { describe, it, expect } from 'vitest'
import { panelPathRedirect } from '~/deeplink/panelPaths'
import { readDeepLink } from '~/deeplink/params'

describe('panelPathRedirect', () => {
  it.each([
    ['/copilot', { copilot: '', full: 'copilot' }],
    ['/copilot/kwami', { copilot: 'kwami', full: 'copilot' }],
    ['/settings', { settings: '', full: 'settings' }],
    ['/settings/themes', { settings: 'themes', full: 'settings' }],
    ['/account/reputation', { account: 'reputation', full: 'account' }],
    ['/connectors/ai', { connectors: 'ai', full: 'connectors' }],
    ['/widgets', { library: '', full: 'library' }],
    ['/widgets/groups', { library: 'groups', full: 'library' }]
  ])('%s opens the panel on its tab, maximized', (path, query) => {
    expect(panelPathRedirect(path)).toEqual({ path: '/', query })
  })

  it('addresses the Marketplace tab by its own key', () => {
    expect(panelPathRedirect('/widgets/marketplace')).toEqual({ path: '/', query: { marketplace: '', full: 'library' } })
  })

  // There is one inbox, in the Community panel.
  it.each([
    ['/account/inbox', 'notifications'],
    ['/account/notices', 'notifications'],
    ['/account/messages', 'messages'],
    ['/account/contacts', 'messages']
  ])('%s leads to the Community panel (%s)', (path, place) => {
    expect(panelPathRedirect(path)).toEqual({ path: '/', query: { community: place, full: 'community' } })
  })

  it('keeps whatever else the link carried', () => {
    expect(panelPathRedirect('/settings/themes', { utm_source: 'mail' }))
      .toEqual({ path: '/', query: { utm_source: 'mail', settings: 'themes', full: 'settings' } })
  })

  it('tolerates a trailing slash', () => {
    expect(panelPathRedirect('/settings/')).toEqual({ path: '/', query: { settings: '', full: 'settings' } })
  })

  it('passes an unknown tab through for the engine to ignore', () => {
    expect(panelPathRedirect('/settings/nope')).toEqual({ path: '/', query: { settings: 'nope', full: 'settings' } })
  })

  it.each(['/', '/community', '/community/feed', '/v1centp', '/p/123', '/settings/themes/extra', '/docs/privacy'])(
    'leaves %s alone',
    (path) => {
      expect(panelPathRedirect(path)).toBeNull()
    }
  )

  // The two modules must agree: what this writes, the reader understands.
  it.each(['/copilot/chat', '/settings/themes', '/widgets/marketplace', '/account/plans', '/connectors'])(
    'writes a query the deep-link reader maximizes (%s)',
    (path) => {
      const target = panelPathRedirect(path)!
      const state = readDeepLink(target.query)
      expect(state.full).toBeDefined()
      expect(Object.keys(state.surfaces).length).toBeGreaterThan(0)
    }
  )
})
