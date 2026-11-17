// Universal Links: the file iOS fetches from this domain to decide whether the
// native app may open its links.
//
// Until this existed, a link shared FROM the app — https://x.nexow.ai/p/<id>,
// /@<username> — opened Safari on a phone that had the app installed, because
// the association was never published. iOS fetches this once at install (and
// periodically after), through Apple's CDN.
//
// A route rather than a file in public/: Apple requires `application/json`, and
// the file it asks for has NO extension, so a static asset server would answer
// application/octet-stream and the association would be ignored — silently,
// which is the whole difficulty with these files.
//
// The paths mirror the deep-link contract the mobile app implements
// (nexow-mobile lib/src/core/route_policy.dart): public post permalinks and
// public profiles, which are exactly the links worth sharing — plus /ws/<id>,
// a widget sent privately, whose link travels in a DM to the one person it is for — and
// `/?copilot=kwami`, the Kwami tab, matched on its query. NOT `*`: every
// other path — the canvas, the panels, OAuth callbacks — must stay in the
// browser, and `NOT ` entries are how you say so.

export default defineEventHandler((event) => {
  const { mobileApp } = useRuntimeConfig()
  const appId = mobileApp.appleAppId

  setHeader(event, 'content-type', 'application/json')
  // Apple re-fetches through its CDN; a day is long enough to be cheap and
  // short enough that adding a path does not need a week to take effect.
  setHeader(event, 'cache-control', 'public, max-age=86400')

  const details = [
    {
      appIDs: [appId],
      components: [
        { '/': '/widget-app/*', exclude: true, comment: 'individual widget PWAs stay in the browser' },
        { '/': '/widget-install*', exclude: true, comment: 'widget installation stays in the browser' },
        // Auth callbacks belong to the browser that started them.
        { '/': '/auth/*', exclude: true, comment: 'sign-in redirects stay in the browser' },
        { '/': '/p/*', comment: 'post permalinks' },
        { '/': '/@*', comment: 'public profiles' },
        // Not public, but a link to one person: the mobile app's "Send privately"
        // messages `/ws/<share-id>`, and the app has a screen for it
        // (WidgetShareScreen). Without this, the recipient's tap opened Safari.
        { '/': '/ws/*', comment: 'widgets sent privately to one person' },
        // The one panel link the app has a screen for (docs/deep-links.md): the home
        // page ONLY when it carries this exact query. `/` with any other query, or
        // none, is still the website.
        { '/': '/', '?': { copilot: 'kwami' }, comment: 'the Copilot\'s Kwami tab' }
      ]
    }
  ]

  return {
    applinks: { details },
    // Declared alongside applinks so a future handoff or shared-credential
    // feature does not need a second association fetch to start working.
    webcredentials: { apps: [appId] }
  }
})
