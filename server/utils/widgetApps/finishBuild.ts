// The last step of a build that finished with no tab to commit it: put its backend and its
// public API online, as a tab does after its own commit (useWidgetVersions, useWidgetApi).
//
// A background build's result is already safe by now. Nothing here may undo that, so this
// never throws, and whatever it could not do stays visible and one click away in the widget.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { planApiPublish } from '~/widgets/apiPublish'
import { isAppWidget } from '~/widgets/apps/tree'
import type { WidgetFile } from '~/widgets/files'
import { deployWidgetApp } from './deployService'
import { chooseEngine } from './engine'

export async function finishBuildOnline(i: {
  supabase: SupabaseClient<Database>
  env?: Record<string, unknown> | null
  userId: string
  widgetId: string
  versionId: string | null
  files: readonly WidgetFile[] | null | undefined
  lineageId?: string | null
  apiSpec?: WidgetApiSpec | null
}): Promise<void> {
  if (i.versionId && i.files && isAppWidget(i.files) && chooseEngine(i.env ?? null) !== 'off') {
    try {
      const result = await deployWidgetApp({
        supabase: i.supabase as never,
        env: i.env ?? null,
        userId: i.userId,
        widgetId: i.widgetId,
        versionId: i.versionId,
        holdRisky: true,
        autoSlug: true
      })
      if (!result.ok) console.warn('[widget-build] automatic deploy refused', i.widgetId, result.reason, result.message)
    } catch (err) {
      console.warn('[widget-build] automatic deploy failed', i.widgetId, err instanceof Error ? err.message : err)
    }
  }

  // Only what needs no connection: which of the owner's connections backs a venue step is
  // resolved from their connection list, which is in their tab. Such a spec stays a draft,
  // and the result card offers to publish it.
  if (i.apiSpec?.controllers?.length && i.lineageId) {
    const plan = planApiPublish(i.apiSpec, [])
    if (!plan.ok) return
    const rpc = i.supabase as unknown as { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }> }
    const { error } = await rpc.rpc('publish_widget_api_as', {
      p_owner: i.userId,
      p_lineage: i.lineageId,
      p_asset_id: null,
      p_slug: i.apiSpec.slug ?? null,
      p_title: i.apiSpec.title ?? null,
      p_description: i.apiSpec.description ?? null,
      p_minimum_auth: i.apiSpec.minimumAuth ?? 'public',
      p_spec: i.apiSpec,
      p_endpoints: plan.rows
    }).then((r) => r, (err: unknown) => ({ error: { message: err instanceof Error ? err.message : String(err) } }))
    if (error) console.warn('[widget-build] automatic API publish failed', i.widgetId, error.message)
  }
}
