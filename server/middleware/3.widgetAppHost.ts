// Keeps each host to its job: installed widgets on apps.nexow.ai, everything else on
// x.nexow.ai (see ~/widgets/pwa/origin for why they are separate).
//
// Only requests that reach the Worker pass through here. Static assets are served first,
// which includes '/' and '/sw.js', so app/spa-loading-template.html handles those. Only GET
// and HEAD redirect, because a redirect would lose a POST body. A host with no sibling maps
// to itself and passes straight through.
import { defineEventHandler, getRequestURL, sendRedirect } from 'h3'
import {
  appsHostRedirectsPath,
  isWidgetAppHost,
  mainAppHostname,
  mainHostRedirectsPath,
  widgetAppHostname
} from '~/widgets/pwa/origin'

export default defineEventHandler((event) => {
  if (event.method !== 'GET' && event.method !== 'HEAD') return
  const url = getRequestURL(event)
  const onAppsHost = isWidgetAppHost(url.hostname)
  const target = onAppsHost
    ? (appsHostRedirectsPath(url.pathname) ? mainAppHostname(url.hostname) : null)
    : (mainHostRedirectsPath(url.pathname) ? widgetAppHostname(url.hostname) : null)
  if (!target || target === url.hostname) return
  url.hostname = target
  return sendRedirect(event, url.toString(), 302)
})
