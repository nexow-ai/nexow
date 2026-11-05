import { defineEventHandler, getRouterParam } from 'h3'
import { readWidgetApp } from '~~/server/utils/widgetApp'

export default defineEventHandler(event => readWidgetApp(event, getRouterParam(event, 'id') ?? ''))
