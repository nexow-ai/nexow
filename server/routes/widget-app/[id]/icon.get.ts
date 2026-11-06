import { defineEventHandler, getRouterParam, sendRedirect, setHeader } from 'h3'
import { readWidgetAppIcon } from '~~/server/utils/widgetApp'

/**
 * The Home Screen icon: the icon the owner chose, else the widget's last rendered
 * still (what the mobile grid shows), else the Nexow icon. Same-origin, so the
 * browser's session cookie reaches it; private, like everything under the scope.
 */
export default defineEventHandler(async (event) => {
  const { widget, thumbnail } = await readWidgetAppIcon(event, getRouterParam(event, 'id') ?? '')
  if (widget.icon?.url) return sendRedirect(event, widget.icon.url, 302)
  if (!thumbnail) return sendRedirect(event, '/apple-touch-icon.png', 302)
  setHeader(event, 'content-type', thumbnail.type)
  return thumbnail.bytes
})
