// Native glance sources have NO raw outbound access, even through old Workers.
// This signed host capability is GET-only, allowlisted, uncached and bounded.
import {defineEventHandler} from 'h3'
import {defineWaRoute,WaRefusal} from '../../utils/widgetApps/waAuth'
import {nativeGlanceHttp} from '../../utils/nativeGlanceHttp'
export default defineEventHandler(defineWaRoute('http-read',async({body,manifest})=>{
 try {return await nativeGlanceHttp(manifest,body)}
 catch(error){throw new WaRefusal(403,error instanceof Error ? error.message : 'Native source read failed','forbidden')}
}))
