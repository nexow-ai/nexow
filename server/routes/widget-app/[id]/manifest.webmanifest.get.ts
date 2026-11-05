import { defineEventHandler, getRouterParam, setHeader } from 'h3'
import { readWidgetApp } from '~~/server/utils/widgetApp'
import { widgetAppManifest } from '~/widgets/pwa/contract'

export default defineEventHandler(async (event) => {
  const widget = await readWidgetApp(event, getRouterParam(event, 'id') ?? '')
  setHeader(event, 'content-type', 'application/manifest+json')
  return widgetAppManifest(widget.id, widget.title, widget.icon?.url)
})
