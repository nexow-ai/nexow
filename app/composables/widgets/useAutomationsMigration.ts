// The real deps for the automations migration (app/widgets/apps/convert/
// migrateAutomations.ts), assembled from the live app: the signed-in account, the
// Supabase client, the widget store, the canvas, the notice log, the toaster and the
// deploy route. Called once per boot from plugins/supabase-auth.client.ts, behind
// 'ready' and under runWithContext (every composable below needs the Nuxt context).
//
// Kept apart from the runner so the runner stays a pure, fake-able function, and so
// this chunk — which pulls the converters and the agents store — loads lazily, after
// the workspace is up.

import type { Database } from '~/types/database.types'
import {
  cloudMigrationSource,
  LEGACY_BOTS_STASH_KEY,
  localMigrationSource,
  migrateAutomationsIfNeeded,
  MIGRATE_ROUTE,
  type MigrateAutomationsOutcome,
  type MigrateItem,
  type MigrateResult,
  type MigrationClient
} from '~/widgets/apps/convert/migrateAutomations'
import { createWidgetRecord, getWidgetRecord, newId, setWidgetChat } from '~/widgets/db'
import { getAgentMemory, listAgents } from '~/agents/agentDb'
import type { LineageActor } from '~/widgets/lineage'
import { isCloudMode } from '~/sync/mode'
import { cacheHas } from '~/sync/cache'
import { enqueueDoc, flushOutbox, hasPendingWrite } from '~/sync/outbox'
import { META_APPS_MIGRATED_DOC_ID, widgetChildId } from '~/sync/docTypes'
import { useNoticeHistory } from '~/composables/ui-chrome/useNoticeHistory'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { notify } from '~/utils/notify'

/** How long the drain before the migrate call keeps flushing. The outbox is
 *  single-flight: a flush already in the air when the records were queued resolves
 *  without them, so one call is not enough — flush again until they are gone. */
const DRAIN_BUDGET_MS = 15_000
const DRAIN_PAUSE_MS = 250

/** Flush until none of these widgets' head or version docs is still queued. */
export async function drainWidgetWrites(widgetIds: readonly string[]): Promise<boolean> {
  const docs: [collection: 'widget' | 'widget-version', docId: string][] = []
  for (const id of widgetIds) {
    docs.push(['widget', id])
    for (const v of (await getWidgetRecord(id))?.versions ?? []) docs.push(['widget-version', widgetChildId(id, v.id)])
  }
  const queued = () => docs.some(([collection, docId]) => hasPendingWrite(collection, docId))
  const deadline = Date.now() + DRAIN_BUDGET_MS
  while (true) {
    await flushOutbox()
    if (!queued()) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, DRAIN_PAUSE_MS))
  }
}

/** Both boot paths (and a re-run of bootForUser for the same account) may call this;
 *  one run at a time, so two passes never race each other's record creation. */
let inFlight: Promise<MigrateAutomationsOutcome> | null = null

export function runAutomationsMigration(): Promise<MigrateAutomationsOutcome> {
  if (inFlight) return inFlight
  inFlight = migrate().finally(() => {
    inFlight = null
  })
  return inFlight
}

async function migrate(): Promise<MigrateAutomationsOutcome> {
  const cloud = isCloudMode()
  const { userId, profile } = useAuth()
  const uid = userId.value
  const username = profile.value?.username ?? null
  const author: LineageActor = {
    ...(uid ? { authorId: uid } : {}),
    ...(username ? { authorUsername: username } : {})
  }
  const agentReaders = { listAgents, getAgentMemory }
  const storage = typeof localStorage === 'undefined' ? null : localStorage
  const source = cloud && uid
    ? cloudMigrationSource(useSupabaseClient<Database>() as unknown as MigrationClient, uid, agentReaders)
    : localMigrationSource(storage, LEGACY_BOTS_STASH_KEY, agentReaders)
  const nuxtApp = useNuxtApp()
  const { t } = nuxtApp.$i18n as { t: (key: string, named?: Record<string, unknown>) => string }
  const dashboards = useDashboards()
  const { record } = useNoticeHistory()

  return migrateAutomationsIfNeeded({
    cloud,
    uid,
    author,
    source,
    db: { getWidgetRecord, createWidgetRecord, setWidgetChat },
    cloudGate: {
      has: () => cacheHas('meta', META_APPS_MIGRATED_DOC_ID),
      write: (at) => enqueueDoc('meta', META_APPS_MIGRATED_DOC_ID, { at })
    },
    storage,
    dashboards: {
      createScreenWithWidgets: dashboards.createScreenWithWidgets,
      setActive: dashboards.setActive
    },
    notices: { record },
    toast: notify,
    migrate: (items: MigrateItem[]) =>
      $fetch<{ results: MigrateResult[] }>(MIGRATE_ROUTE, { method: 'POST', body: { items } }),
    flush: drainWidgetWrites,
    t,
    mintId: newId,
    now: Date.now,
    log: (message, err) => console.warn(`[nexow] ${message}`, err ?? '')
  })
}
