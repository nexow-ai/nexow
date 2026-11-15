import { mobileDataSessionId, readMobileDataEmbed } from '~~/server/utils/mobileWidgetData'
export default defineEventHandler(event => readMobileDataEmbed(event, mobileDataSessionId(event)))
