// GET /api/widgets/apps/status?lineageId=…
//
// What the workbench's Backend tab shows: the caller's OWN deployment of the
// lineage with its jobs, last runs and which declared secrets are set (names and
// flags only — never a value, never ciphertext), plus the canonical deployment
// an installed copy would talk to (id, deployer, liveness — nothing else). An app
// with declared agents also gets each agent's memory and recent runs (the Agents tab);
// those runs are kept out of `runs`, which is the backend's own invocations.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { AGENT_MEMORY_COLLECTION } from '~/widgets/apps/manifest'
import { appCloudflareEnv } from '../../../utils/widgetApps/appRoutes'
import { chooseEngine } from '../../../utils/widgetApps/engine'
import {
  appTable,
  loadCanonicalDeployment,
  loadDeploymentFor,
  type DeploymentRow,
  type JobRow,
  type RunInsert
} from '../../../utils/widgetApps/deployments'
import type { MemberRow, SecretRow } from '../../../utils/widgetApps/deployService'
import { requireUserId } from '../../../utils/requestUser'

const RUNS_SHOWN = 20
const AGENT_RUNS_SHOWN = 40
const MEMBERS_COUNTED = 1000

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to see app status')
  const query = getQuery(event)
  const lineageId = typeof query.lineageId === 'string' ? query.lineageId.trim() : ''
  if (!lineageId || lineageId.length > 200) throw createError({ statusCode: 400, statusMessage: 'lineageId is required' })

  const supabase = serverSupabaseServiceRole<Database>(event)
  // A read that FAILED must not come back as "nothing deployed": the tab would offer a
  // Deploy for a live app and show empty jobs / runs. 503 = the tab retries, then says so.
  const unavailable = (what: string, message: string) =>
    createError({ statusCode: 503, statusMessage: `Could not read the ${what}`, message: `Could not read the ${what}: ${message}` })
  const [own, canonical] = await Promise.all([
    loadDeploymentFor(supabase, lineageId, userId, { strict: true }).catch((e: Error) => {
      throw unavailable('deployment', e.message)
    }),
    // Lenient on purpose: the canonical pointer only matters to an installed copy, and
    // its absence already reads as "talk to your own".
    loadCanonicalDeployment(supabase, lineageId)
  ])

  let detail: {
    jobs: JobRow[]
    runs: Array<RunInsert & { id?: string }>
    secrets: Array<{ name: string; set: boolean }>
    membersCount: number
    agentRuns: Array<RunInsert & { id?: string }>
    agentMemory: Array<{ agent: string; text: string; updatedAt: number | null }>
  } | null = null
  if (own && own.status !== 'removed') {
    const hasAgents = Object.keys(own.manifest.agents ?? {}).length > 0
    const none = Promise.resolve({ data: [], error: null })
    const [jobsRes, runsRes, secretsRes, membersRes, agentRunsRes, memoryRes] = await Promise.all([
      appTable<JobRow>(supabase, 'widget_app_jobs').select('*').eq('deployment_id', own.id).order('name', { ascending: true }),
      appTable<RunInsert>(supabase, 'widget_app_runs').select('*').eq('deployment_id', own.id).neq('trigger', 'agent').order('started_at', { ascending: false }).limit(RUNS_SHOWN),
      appTable<SecretRow>(supabase, 'widget_app_secrets').select('name').eq('deployment_id', own.id),
      appTable<MemberRow>(supabase, 'widget_app_members').select('user_id').eq('deployment_id', own.id).eq('status', 'active').limit(MEMBERS_COUNTED),
      hasAgents
        ? appTable<RunInsert>(supabase, 'widget_app_runs').select('*').eq('deployment_id', own.id).eq('trigger', 'agent').order('started_at', { ascending: false }).limit(AGENT_RUNS_SHOWN)
        : none,
      hasAgents
        ? appTable<{ id: string; data: unknown }>(supabase, 'widget_app_rows').select('id, data').eq('deployment_id', own.id).eq('collection', AGENT_MEMORY_COLLECTION).eq('deleted', false)
        : none
    ])
    const failed = [jobsRes, runsRes, secretsRes, membersRes, agentRunsRes, memoryRes].find((res) => res.error)
    if (failed?.error) throw unavailable('deployment detail', failed.error.message)
    const setNames = new Set(((secretsRes.data ?? []) as Pick<SecretRow, 'name'>[]).map((s) => s.name))
    detail = {
      jobs: (jobsRes.data ?? []) as JobRow[],
      runs: (runsRes.data ?? []) as Array<RunInsert & { id?: string }>,
      secrets: (own.manifest.secrets ?? []).map((name) => ({ name, set: setNames.has(name) })),
      membersCount: ((membersRes.data ?? []) as unknown[]).length,
      agentRuns: (agentRunsRes.data ?? []) as Array<RunInsert & { id?: string }>,
      agentMemory: ((memoryRes.data ?? []) as Array<{ id: string; data: { text?: unknown; updatedAt?: unknown } | null }>).map((r) => ({
        agent: r.id,
        text: typeof r.data?.text === 'string' ? r.data.text : '',
        updatedAt: typeof r.data?.updatedAt === 'number' ? r.data.updatedAt : null
      }))
    }
  }

  type OwnView = DeploymentRow & NonNullable<typeof detail>
  const ownView: OwnView | null = own && detail ? ({ ...own, ...detail } as OwnView) : null
  return {
    // Whether this deployment can run a backend at all, so the tab can say so before a deploy.
    engine: chooseEngine(appCloudflareEnv(event)),
    own: ownView,
    canonical: canonical
      ? { id: canonical.id, deployerId: canonical.deployer_id, status: canonical.status, live: canonical.status === 'active' }
      : null
  }
})
