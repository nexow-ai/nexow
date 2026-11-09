import { defineEventHandler, getRouterParam, sendRedirect, setHeader } from 'h3'
import { readWidgetAppIcon } from '~~/server/utils/widgetApp'

/**
 * The Home Screen icon: the icons drawn for the app, else the icon the owner chose on the phone,
 * else the widget's last rendered still (what the mobile grid shows), else the Nexow icon.
 * Private, like everything under the scope: the browser's session cookie, or the signature the
 * manifest carries (see readWidgetAppIcon).
 */
export default defineEventHandler(async (event) => {
  const icon = await readWidgetAppIcon(event, getRouterParam(event, 'id') ?? '')
  const chosen = icon.pwa?.icons.any512 ?? icon.iconUrl
  if (chosen) return sendRedirect(event, chosen, 302)
  if (!icon.thumbnail) return sendRedirect(event, '/apple-touch-icon.png', 302)
  setHeader(event, 'content-type', icon.thumbnail.type)
  setHeader(event, 'x-content-type-options', 'nosniff')
  return icon.thumbnail.bytes
})
