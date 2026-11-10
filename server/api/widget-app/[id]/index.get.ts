import { defineEventHandler, getQuery, getRouterParam } from 'h3'
import { readWidgetApp, readWidgetAppVersion } from '~~/server/utils/widgetApp'

export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id') ?? ''
  return getQuery(event).head === '1' ? readWidgetAppVersion(event, id) : readWidgetApp(event, id)
})
