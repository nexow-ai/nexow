// POST /api/widgets/apps/migrate { items: [{ kind: 'bot' | 'agent', id, widgetId, lineageId }] }
//
// The service-role step of the automatic bots/agents → widget apps migration
// (plan Part M3 step 4). The client has already converted each automation into a
// widget record and placed it on the Automations screen; this call deploys the
// backend under the caller, carries runs/health/memory and the referenced cloud
// credentials over, and marks the source row so the legacy sweeps leave it alone.
//
// One answer per item, never a thrown error for a single item's refusal: the
// client's ledger is per row, and a fleet where one bot's backend fails to deploy
// must still migrate the other forty-nine. A deploy failure leaves the source
// UNMARKED (the client retries next boot; the legacy sweep keeps ticking it) and
// the widget in place — see server/utils/widgetApps/legacyMigration.ts.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appCloudflareEnv, readAppBody } from '../../../utils/widgetApps/appRoutes'
import { legacyMigrateAutomation, parseLegacyMigrateItems, type LegacyMigrateResult } from '../../../utils/widgetApps/legacyMigration'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to migrate your automations')
  const body = await readAppBody(event)
  const items = parseLegacyMigrateItems(body.items)

  const supabase = serverSupabaseServiceRole<Database>(event)
  const env = appCloudflareEnv(event)
  const results: LegacyMigrateResult[] = []
  // Sequential on purpose: every item deploys a script and the deployments quota
  // is read per deploy, so a parallel burst would let a fleet overshoot the plan.
  for (const item of items) {
    try {
      results.push(await legacyMigrateAutomation({ supabase, env, event, userId, item }))
    } catch (err) {
      // A database error on one item is that item's failure, not the call's: the
      // source stays unmarked and comes back next boot.
      const message = err instanceof Error ? err.message : String(err)
      console.warn('[widget-apps] migration failed', item.kind, item.id, message)
      results.push({ id: item.id, kind: item.kind, ok: false, deployed: false, reason: `error: ${message}` })
    }
  }
  return { results }
})
