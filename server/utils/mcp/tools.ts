// The Nexow tools an MCP client (Claude) can call on the signed-in user's behalf.
//
// Every read and write goes through `ctx.db`, the RLS client bound to the caller's
// own token, so a tool can only ever touch what the user's browser could — the same
// policies, the same second-factor gate. The one exception is the build-job row a
// new widget needs: widget_build_jobs is insert-only for the service role (0042), so
// that single insert uses it, after the widget itself was created as the user.
//
// Results are deliberately boring JSON: ids, titles, states. Never vault secrets,
// connection credentials, tokens, or other people's private rows.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { parseWidgetIcon } from '~/widgets/widgetIcon'
import { readWidgetEmbed, writeWidgetState } from '../widgetEmbed'
import { listAllWidgets, readLayout, readWidgetState, resolveActiveScreen } from '../copilotUserData'
import { addWidgetToScreen, queueServerWidgetTurn, removeWidgetFromScreen, renameWidgetOnScreen } from '../copilotWidgetBuild'
import { ToolError, type McpTool } from './protocol'

type Db = SupabaseClient<Database>

export interface McpToolContext {
  userId: string
  email: string | null
  clientId: string
  db: Db
  /** The service role, for the build-job insert only. */
  service: () => Db
}

const MAX_PROMPT_CHARS = 8_000
const MAX_TITLE_CHARS = 80
const MAX_POST_CHARS = 5_000
const MAX_STATE_BYTES = 256 * 1024
const MAX_CODE_CHARS = 40_000

function str(args: Record<string, unknown>, key: string, opts: { required?: boolean, max?: number } = {}): string | undefined {
  const raw = args[key]
  if (raw === undefined || raw === null || raw === '') {
    if (opts.required) throw new ToolError(`"${key}" is required`)
    return undefined
  }
  if (typeof raw !== 'string') throw new ToolError(`"${key}" must be a string`)
  const value = raw.trim()
  if (!value && opts.required) throw new ToolError(`"${key}" is required`)
  if (opts.max && value.length > opts.max) throw new ToolError(`"${key}" is too long (max ${opts.max} characters)`)
  return value || undefined
}

function obj(properties: Record<string, unknown>, required: string[] = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

const ID = (what: string) => ({ type: 'string', description: `The ${what} id, as returned by another Nexow tool.`, maxLength: 128 })

/** The widget heads' status fields, without the (large) version bodies. */
async function widgetHeads(db: Db, userId: string): Promise<Map<string, { active: string | null, icon: string | null }>> {
  const { data, error } = await db
    .from('user_docs')
    .select('doc_id, deleted, active:data->activeVersionId, icon:data->icon')
    .eq('user_id', userId)
    .eq('collection', 'widget')
  if (error) throw new Error(`widget heads read failed: ${error.message}`)
  const out = new Map<string, { active: string | null, icon: string | null }>()
  for (const r of (data ?? []) as unknown as { doc_id: string, deleted: boolean, active: unknown, icon: unknown }[]) {
    if (r.deleted) continue
    out.set(r.doc_id, { active: typeof r.active === 'string' ? r.active : null, icon: parseWidgetIcon(r.icon)?.url ?? null })
  }
  return out
}

async function findWidget(ctx: McpToolContext, widgetId: string) {
  const all = await listAllWidgets(ctx.db, ctx.userId)
  const hit = all.find(x => x.widget.id === widgetId)
  if (!hit) throw new ToolError(`No widget with id ${widgetId} on any of your dashboards. Call list_widgets to see them.`)
  return hit
}

export const MCP_TOOLS: McpTool<McpToolContext>[] = [
  {
    name: 'whoami',
    title: 'Who am I',
    description: 'The Nexow account this connector is signed in as: user id, username, display name and email.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx) {
      const { data } = await ctx.db.from('profiles').select('username, display_name').eq('id', ctx.userId).maybeSingle()
      const p = data as { username?: string | null, display_name?: string | null } | null
      return { userId: ctx.userId, username: p?.username ?? null, displayName: p?.display_name ?? null, email: ctx.email }
    }
  },
  {
    name: 'list_workspaces',
    title: 'List workspaces',
    description: 'The user\'s Nexow workspaces and the dashboards (screens) in each, with how many widgets every dashboard holds.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx) {
      const row = await readLayout(ctx.db, ctx.userId)
      return {
        workspaces: (row?.layout.workspaces ?? []).map(ws => ({
          id: ws.id,
          name: ws.name,
          dashboards: ws.dashboards.map(d => ({ id: d.id, name: d.name, widgetCount: d.widgets?.length ?? 0 }))
        }))
      }
    }
  },
  {
    name: 'list_dashboards',
    title: 'List dashboards',
    description: 'The dashboards (screens) of one workspace — or of every workspace when workspace_id is omitted — with the widgets placed on each (id and title).',
    inputSchema: obj({ workspace_id: ID('workspace') }),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx, args) {
      const wsId = str(args, 'workspace_id', { max: 128 })
      const row = await readLayout(ctx.db, ctx.userId)
      const workspaces = (row?.layout.workspaces ?? []).filter(ws => !wsId || ws.id === wsId)
      if (wsId && !workspaces.length) throw new ToolError(`No workspace with id ${wsId}. Call list_workspaces to see them.`)
      return {
        dashboards: workspaces.flatMap(ws => ws.dashboards.map(d => ({
          id: d.id,
          name: d.name,
          workspaceId: ws.id,
          workspaceName: ws.name,
          widgets: (d.widgets ?? []).map(w => ({ id: w.id, title: w.title }))
        })))
      }
    }
  },
  {
    name: 'list_widgets',
    title: 'List widgets',
    description: 'Every widget on the user\'s dashboards: id, title, the dashboard it sits on, whether it has a built version yet ("ready") or is still a "draft", and its icon URL when one was chosen.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx) {
      const [placed, heads, row] = await Promise.all([listAllWidgets(ctx.db, ctx.userId), widgetHeads(ctx.db, ctx.userId), readLayout(ctx.db, ctx.userId)])
      const names = new Map<string, string>()
      for (const ws of row?.layout.workspaces ?? []) for (const d of ws.dashboards) names.set(d.id, d.name)
      return {
        widgets: placed.map(({ screenId, widget }) => {
          const head = heads.get(widget.id)
          return {
            id: widget.id,
            title: widget.title,
            dashboardId: screenId,
            dashboardName: names.get(screenId) ?? null,
            status: head?.active ? 'ready' : 'draft',
            icon: head?.icon ?? null
          }
        })
      }
    }
  },
  {
    name: 'get_widget',
    title: 'Get widget',
    description: 'One widget\'s details: title, active version id, icon, the list of its source files and the entry file\'s code (truncated when very long). Use get_widget_state for the data it stores.',
    inputSchema: obj({ widget_id: ID('widget') }, ['widget_id']),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx, args) {
      const id = str(args, 'widget_id', { required: true, max: 128 })!
      const w = await readWidgetEmbed(ctx.db, ctx.userId, id).catch(() => null)
      if (!w) throw new ToolError(`Widget ${id} has no built version yet, was deleted, or is not yours.`)
      const code = w.code.length > MAX_CODE_CHARS ? `${w.code.slice(0, MAX_CODE_CHARS)}\n/* … truncated */` : w.code
      return {
        id: w.id,
        title: w.title,
        versionId: w.versionId,
        icon: w.icon?.url ?? null,
        files: (w.files ?? []).map(f => f.path),
        code,
        venues: w.venues ?? [],
        updatedAt: w.updatedAt ?? null
      }
    }
  },
  {
    name: 'get_widget_state',
    title: 'Get widget state',
    description: 'The data a widget has saved for the user (its persisted state object).',
    inputSchema: obj({ widget_id: ID('widget') }, ['widget_id']),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx, args) {
      const id = str(args, 'widget_id', { required: true, max: 128 })!
      return { widgetId: id, state: await readWidgetState(ctx.db, ctx.userId, id) }
    }
  },
  {
    name: 'list_my_posts',
    title: 'List my posts',
    description: 'The user\'s most recent community posts (newest first): text, kind, visibility and counts.',
    inputSchema: obj({ limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many posts (default 20).' } }),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx, args) {
      const limit = Math.min(50, Math.max(1, Number.isInteger(args.limit) ? Number(args.limit) : 20))
      const { data, error } = await ctx.db
        .from('profile_posts')
        .select('id, body, kind, visibility, like_count, comment_count, view_count, created_at')
        .eq('profile_id', ctx.userId)
        .order('created_at', { ascending: false })
        .limit(limit)
      if (error) throw new Error(`posts read failed: ${error.message}`)
      return { posts: data ?? [] }
    }
  },
  {
    name: 'get_credit_balance',
    title: 'Get credit balance',
    description: 'The user\'s Nexow AI credits: balance, credits currently held by running builds, what is available, and their plan.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx) {
      const { data, error } = await ctx.db.from('credit_accounts').select('balance, held, plan_key').eq('user_id', ctx.userId).maybeSingle()
      if (error) throw new Error(`credits read failed: ${error.message}`)
      const row = data as { balance?: number, held?: number, plan_key?: string | null } | null
      const balance = Number(row?.balance ?? 0)
      const held = Number(row?.held ?? 0)
      return { balance, held, available: Math.max(0, balance - held), plan: row?.plan_key ?? 'free' }
    }
  },
  {
    name: 'create_widget_from_prompt',
    title: 'Create a widget',
    description: 'Create a new widget on one of the user\'s dashboards from a natural-language description, and start building it. Spends the user\'s Nexow AI credits. Returns at once with the widget id and a build job id: the build takes one to several minutes — poll get_build_job, then read the result with get_widget. Without dashboard_id the widget goes on the dashboard the user last opened.',
    inputSchema: obj({
      prompt: { type: 'string', description: 'What the widget should show or do.', maxLength: MAX_PROMPT_CHARS },
      title: { type: 'string', description: 'Optional widget title.', maxLength: MAX_TITLE_CHARS },
      dashboard_id: ID('dashboard')
    }, ['prompt']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(ctx, args) {
      const prompt = str(args, 'prompt', { required: true, max: MAX_PROMPT_CHARS })!
      const title = str(args, 'title', { max: MAX_TITLE_CHARS })
      const dashboardId = str(args, 'dashboard_id', { max: 128 })

      const { data: credits } = await ctx.db.from('credit_accounts').select('balance, held').eq('user_id', ctx.userId).maybeSingle()
      const c = credits as { balance?: number, held?: number } | null
      if (Number(c?.balance ?? 0) - Number(c?.held ?? 0) <= 0) {
        throw new ToolError('The user has no Nexow AI credits left. They can top up in Nexow → Plans.')
      }

      let screenId = dashboardId
      if (screenId) {
        const row = await readLayout(ctx.db, ctx.userId)
        if (!row?.layout.workspaces.some(ws => ws.dashboards.some(d => d.id === screenId))) {
          throw new ToolError(`No dashboard with id ${screenId}. Call list_dashboards to see them.`)
        }
      } else {
        screenId = (await resolveActiveScreen(ctx.db, ctx.userId, {}))?.screenId
        if (!screenId) throw new ToolError('The user has no dashboard yet. Ask them to open Nexow once to create one.')
      }

      let widget
      try {
        ;({ widget } = await addWidgetToScreen(ctx.db, ctx.userId, screenId, { title }))
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : 'Could not add a widget to that dashboard')
      }
      try {
        const { jobId } = await queueServerWidgetTurn(ctx.db, ctx.service(), ctx.userId, {
          widgetId: widget.id,
          prompt,
          reasoningLevel: 'balanced',
          webSearch: false
        })
        return {
          widgetId: widget.id,
          title: widget.title,
          dashboardId: screenId,
          jobId,
          status: 'queued',
          next: 'Poll get_build_job with this jobId until status is "done" or "error", then call get_widget.'
        }
      } catch (err) {
        // Nothing will build it: take the empty box back off the dashboard.
        await removeWidgetFromScreen(ctx.db, ctx.userId, screenId, widget.id).catch(() => {})
        throw err
      }
    }
  },
  {
    name: 'get_build_job',
    title: 'Get build job',
    description: 'The progress of a widget build started by create_widget_from_prompt: status (queued, running, done, error), current phase and any error message.',
    inputSchema: obj({ job_id: ID('build job') }, ['job_id']),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx, args) {
      const id = str(args, 'job_id', { required: true, max: 128 })!
      const { data, error } = await ctx.db
        .from('widget_build_jobs')
        .select('id, widget_id, status, phase, error, version_id, created_at, updated_at')
        .eq('id', id)
        .eq('user_id', ctx.userId)
        .maybeSingle()
      if (error) throw new Error(`build job read failed: ${error.message}`)
      if (!data) throw new ToolError(`No build job with id ${id}.`)
      const job = data as Record<string, unknown>
      return {
        jobId: job.id,
        widgetId: job.widget_id,
        status: job.status,
        phase: job.phase ?? null,
        error: job.error ?? null,
        versionId: job.version_id ?? null,
        createdAt: job.created_at,
        updatedAt: job.updated_at
      }
    }
  },
  {
    name: 'rename_widget',
    title: 'Rename widget',
    description: 'Change a widget\'s title on the user\'s dashboard.',
    inputSchema: obj({ widget_id: ID('widget'), title: { type: 'string', maxLength: MAX_TITLE_CHARS } }, ['widget_id', 'title']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(ctx, args) {
      const id = str(args, 'widget_id', { required: true, max: 128 })!
      const title = str(args, 'title', { required: true, max: MAX_TITLE_CHARS })!
      const { screenId } = await findWidget(ctx, id)
      await renameWidgetOnScreen(ctx.db, ctx.userId, screenId, id, title)
      return { widgetId: id, title }
    }
  },
  {
    name: 'update_widget_state',
    title: 'Update widget state',
    description: 'Replace the data a widget has saved (its whole state object) — for example to change a watchlist or settings the widget reads. Read it first with get_widget_state and send back the full, modified object.',
    inputSchema: obj({ widget_id: ID('widget'), state: { type: 'object', description: 'The complete new state object.' } }, ['widget_id', 'state']),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run(ctx, args) {
      const id = str(args, 'widget_id', { required: true, max: 128 })!
      const state = args.state
      if (!state || typeof state !== 'object' || Array.isArray(state)) throw new ToolError('"state" must be an object')
      if (JSON.stringify(state).length > MAX_STATE_BYTES) throw new ToolError('"state" is too large (max 256 KB)')
      await findWidget(ctx, id)
      await writeWidgetState(ctx.db, ctx.userId, id, state as Record<string, unknown>)
      return { widgetId: id, saved: true }
    }
  },
  {
    name: 'publish_post',
    title: 'Publish a community post',
    description: 'Publish a text post on the user\'s Nexow community profile. It is visible to other people (by default to everyone), so only call this after the user has explicitly confirmed the exact text and the audience in this conversation.',
    inputSchema: obj({
      text: { type: 'string', maxLength: MAX_POST_CHARS },
      visibility: { type: 'string', enum: ['public', 'followers', 'contacts', 'private'], description: 'Who can see it (default public).' }
    }, ['text']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async run(ctx, args) {
      const text = str(args, 'text', { required: true, max: MAX_POST_CHARS })!
      const visibility = str(args, 'visibility') ?? 'public'
      if (!['public', 'followers', 'contacts', 'private'].includes(visibility)) throw new ToolError('"visibility" must be public, followers, contacts or private')
      const { data, error } = await ctx.db
        .from('profile_posts')
        .insert({ profile_id: ctx.userId, body: text, kind: 'text', visibility })
        .select('id, created_at')
        .single()
      if (error || !data) throw new ToolError(`The post could not be published: ${error?.message ?? 'no row'}`)
      return { postId: data.id, visibility, createdAt: data.created_at }
    }
  }
]
