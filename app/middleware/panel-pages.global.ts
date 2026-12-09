// /copilot, /settings, /account, /widgets, /connectors (and their /<tab>) were the
// panels as pages of the app shell. There is no shell any more: each address leads
// to the canvas with that panel open on that tab, maximized (deeplink/panelPaths.ts).
//
// Global, and first: with the page files gone those paths would otherwise be taken
// for a public profile (`/settings` matches `/[username]`).
import { panelPathRedirect } from '~/deeplink/panelPaths'
import type { DeepLinkQuery } from '~/deeplink/params'

export default defineNuxtRouteMiddleware((to) => {
  const target = panelPathRedirect(to.path, to.query as DeepLinkQuery)
  if (!target) return
  return navigateTo({ path: target.path, query: target.query as Record<string, string> }, { replace: true, redirectCode: 302 })
})
