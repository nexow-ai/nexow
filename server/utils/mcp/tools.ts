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
import { persistBuildResult } from '../widgetBuildJobs'
import { WIDGET_CONTRACT_PROMPT } from '~/codegen/widgetPrompt'
import { ENTRY_PATH, MAX_FILES, MAX_TREE_CHARS, isValidPath, normalizeFiles, type WidgetFile } from '~/widgets/files'
import { PHONE_FIRST_BAR, widgetQualityIssues } from './quality'
import { WIDGET_EXAMPLES, loadWidgetExample } from './examples'
import { isAppWidget } from '~/widgets/apps/tree'
import { htmlTitle, htmlToWidgetCode, looksLikeHtml } from '~/widgets/htmlArtifact'
import { deployWidgetApp } from '../widgetApps/deployService'
import { chooseEngine } from '../widgetApps/engine'
import { jobsNeedApproval, type HeldManifest } from '../widgetApps/holds'
import { ToolError, type McpTool } from './protocol'

type Db = SupabaseClient<Database>

export interface McpToolContext {
  userId: string
  email: string | null
  clientId: string
  db: Db
  /** The service role, for the build-job insert and the backend deploy only. */
  service: () => Db
  /** The Worker's env bag (where the backend engine lives), or null off Cloudflare. */
  env: Record<string, unknown> | null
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

/** The dashboard a new widget goes on: the one named (if it is the caller's), else
 *  the one the user last opened. */
async function targetDashboard(ctx: McpToolContext, dashboardId: string | undefined): Promise<string> {
  if (dashboardId) {
    const row = await readLayout(ctx.db, ctx.userId)
    if (!row?.layout.workspaces.some(ws => ws.dashboards.some(d => d.id === dashboardId))) {
      throw new ToolError(`No dashboard with id ${dashboardId}. Call list_dashboards to see them.`)
    }
    return dashboardId
  }
  const screenId = (await resolveActiveScreen(ctx.db, ctx.userId, {}))?.screenId
  if (!screenId) throw new ToolError('The user has no dashboard yet. Ask them to open Nexow once to create one.')
  return screenId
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

/** The authoring guide, served in pages: the full widget contract the Nexow builder
 *  itself follows (~100 KB) does not fit in one tool result. */
const GUIDE_PAGE_CHARS = 40_000
const GUIDE_PREFACE = `You are writing a Nexow widget yourself, to hand it over with create_widget_from_code or update_widget_code. Everything below is the contract Nexow's own builder follows — the runtime, the ctx API, data access, styling and the rules a widget must respect. Read every page before writing code. Ignore the parts about tools, tool turns and output format: you return the files as the tool's arguments instead (the entry file must be "${ENTRY_PATH}"). Building here costs the user no Nexow credits.

Every new widget with a headline number, a progress, a short list, a trend or a date should call ctx.glance.set (see the ctx API): it is what the user's phone home screen widget shows. When the user wants an EXISTING widget on their phone's home screen with live data, add a fitting ctx.glance.set to its code with update_widget_code — that is free, where asking the Nexow app to do it spends credits.

`
const GUIDE = `${GUIDE_PREFACE}${PHONE_FIRST_BAR}\n\nTo see the bar met, read ONE reference widget with get_widget_example (pick the closest kind; each is ~15k tokens, so one is enough).\n\n${WIDGET_CONTRACT_PROMPT}`
const GUIDE_PAGES = Math.ceil(GUIDE.length / GUIDE_PAGE_CHARS)

/** A widget's source from the tool arguments: one `code` string (the entry file), or a
 *  `files` tree whose entry is index.js. Validated with the app's own path rules. */
function widgetSource(args: Record<string, unknown>): { code: string, files: WidgetFile[] } {
  let files: WidgetFile[]
  if (Array.isArray(args.files) && args.files.length) {
    if (args.files.length > MAX_FILES) throw new ToolError(`A widget has at most ${MAX_FILES} files`)
    files = args.files.map((f, i) => {
      const file = f as { path?: unknown, code?: unknown }
      if (typeof file?.path !== 'string' || typeof file?.code !== 'string') throw new ToolError(`files[${i}] needs a "path" and a "code" string`)
      if (!isValidPath(file.path)) throw new ToolError(`files[${i}].path "${file.path}" is not a valid widget file path (relative, letters/digits/._-/, a .js/.css/.json/… extension, no "..")`)
      return { path: file.path, code: file.code }
    })
  } else if (typeof args.code === 'string' && args.code.trim()) {
    // A whole HTML page (a Claude artifact pasted as-is) becomes a widget that replays
    // it, rather than an entry module that fails to parse. See ~/widgets/htmlArtifact.
    files = [{ path: ENTRY_PATH, code: looksLikeHtml(args.code) ? htmlToWidgetCode(args.code) : args.code }]
  } else {
    throw new ToolError(`Send the widget source as "code" (the ${ENTRY_PATH} entry) or as "files"`)
  }
  const tree = normalizeFiles(files)
  const entry = tree.find(f => f.path === ENTRY_PATH)
  if (!entry || !entry.code.trim()) throw new ToolError(`The widget needs a non-empty ${ENTRY_PATH} entry file`)
  if (tree.reduce((n, f) => n + f.code.length, 0) > MAX_TREE_CHARS) throw new ToolError(`The widget source is too large (max ${MAX_TREE_CHARS} characters)`)
  return { code: entry.code, files: tree }
}

/** The phone-first check, phrased for the model: fix and save again, or tell the user. */
function qualityReport(files: readonly WidgetFile[]) {
  const issues = widgetQualityIssues(files)
  return issues.length
    ? { qualityIssues: issues, next: 'The widget is saved, but it misses parts of the phone-first quality bar. Fix these and save again with update_widget_code (it keeps the history) before handing it to the user.' }
    : { qualityIssues: [] as string[] }
}

const SOURCE_SCHEMA = {
  code: { type: 'string', description: `The complete ${ENTRY_PATH} entry module, for a single-file widget.` },
  files: {
    type: 'array',
    description: `For a multi-file widget: every file of the tree, ${ENTRY_PATH} included. Use either code or files.`,
    maxItems: MAX_FILES,
    items: { type: 'object', properties: { path: { type: 'string' }, code: { type: 'string' } }, required: ['path', 'code'], additionalProperties: false }
  }
}

/**
 * Put a saved tree's backend online, as a Nexow build's goes online (finishBuildOnline):
 * deployed as the owner, every later save redeploys, and whatever would spend their
 * credits unattended or expose their connections is held for one click in the widget.
 * The authoring guide promises exactly this, so a tree with app.json must not just sit
 * there. Never throws: the code is saved either way, and the result tells the model
 * what to fix.
 */
async function bringBackendOnline(ctx: McpToolContext, widgetId: string, versionId: string | null, files: readonly WidgetFile[]): Promise<{ backend?: Record<string, unknown> }> {
  if (!versionId || !isAppWidget(files)) return {}
  if (chooseEngine(ctx.env) === 'off') {
    return { backend: { status: 'unavailable', next: 'Backend hosting is not available on this Nexow deployment, so app.json and backend/ will not run. Rework the widget to run on the frontend alone (ctx.data, ctx.store, ctx.room), or tell the user which part needs backend hosting.' } }
  }
  try {
    const result = await deployWidgetApp({ supabase: ctx.service(), env: ctx.env, userId: ctx.userId, widgetId, versionId, holdRisky: true, autoSlug: true })
    if (!result.ok) {
      return { backend: { status: 'not_deployed', reason: result.reason, message: result.message, ...(result.issues?.length ? { issues: result.issues } : {}), next: 'Fix this and save again with update_widget_code: every save redeploys.' } }
    }
    const manifest = result.deployment.manifest as HeldManifest
    const heldRoutes = Object.keys(manifest.heldRoutes ?? {})
    const heldJobs = jobsNeedApproval(manifest)
    return {
      backend: {
        status: result.deployment.status,
        slug: result.deployment.slug,
        ...(heldRoutes.length ? { heldRoutes } : {}),
        // New AI jobs start paused until the owner says yes; ones they already approved stay on.
        ...(heldJobs ? { aiJobsNeedOwnerApproval: true } : {}),
        ...(heldRoutes.length || heldJobs ? { next: 'Part of the backend waits for one click from the owner in the widget, because it would spend their credits unattended or expose their connections: held routes, and scheduled AI jobs they have not approved yet. Tell the user.' } : {})
      }
    }
  } catch (err) {
    console.warn('[mcp] backend deploy failed', widgetId, err instanceof Error ? err.message : err)
    return { backend: { status: 'not_deployed', message: 'The deploy failed on the Nexow side. The owner can retry from the widget\'s Backend tab.' } }
  }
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
    name: 'get_widget_authoring_guide',
    title: 'Get the widget authoring guide',
    description: `How to write a Nexow widget yourself: the runtime, the ctx API, data access and the rules Nexow's own builder follows. Read ALL pages (page 1 to ${GUIDE_PAGES}) before calling create_widget_from_code or update_widget_code.`,
    inputSchema: obj({ page: { type: 'integer', minimum: 1, maximum: GUIDE_PAGES, description: `Page 1 to ${GUIDE_PAGES}.` } }),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(_ctx, args) {
      const page = Number.isInteger(args.page) ? Number(args.page) : 1
      if (page < 1 || page > GUIDE_PAGES) throw new ToolError(`"page" must be between 1 and ${GUIDE_PAGES}`)
      const text = GUIDE.slice((page - 1) * GUIDE_PAGE_CHARS, page * GUIDE_PAGE_CHARS)
      return `Page ${page} of ${GUIDE_PAGES}${page < GUIDE_PAGES ? ` — continue with page ${page + 1}` : ' (last page)'}\n\n${text}`
    }
  },
  {
    name: 'get_widget_example',
    title: 'Get a reference widget',
    description: 'The full code of one widget from Nexow\'s template library, built to the phone-first quality bar — the level to match. Without slug: the list of examples (kind, what it does, size). With slug: its code. Each is large (~15k tokens), so read ONE, the closest to what you are building.',
    inputSchema: obj({ slug: { type: 'string', enum: WIDGET_EXAMPLES.map(e => e.slug), description: 'Which example.' } }),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    async run(_ctx, args) {
      const slug = str(args, 'slug', { max: 64 })
      if (!slug) return { examples: WIDGET_EXAMPLES.map(({ slug, title, kind, description, chars }) => ({ slug, title, kind, description, approxTokens: Math.round(chars / 4) })) }
      const example = WIDGET_EXAMPLES.find(e => e.slug === slug)
      if (!example) throw new ToolError(`Unknown example "${slug}". Call get_widget_example without a slug for the list.`)
      const code = await loadWidgetExample(slug)
      if (!code) throw new Error(`widget example ${slug} is missing from the server assets`)
      return `// Reference widget "${example.title}" (${example.kind}) from Nexow's template library.\n${code}`
    }
  },
  {
    name: 'create_widget_from_code',
    title: 'Create a widget (you write the code)',
    description: 'THE DEFAULT WAY TO CREATE A WIDGET whenever the user asks for one. You write the code and Nexow stores and runs it: no Nexow credits are spent. Read get_widget_authoring_guide (all pages) and one get_widget_example first. The result lists qualityIssues against the phone-first bar: fix them with update_widget_code. Without dashboard_id the widget goes on the dashboard the user last opened. Returns the widget id and its first version id.',
    inputSchema: obj({
      title: { type: 'string', description: 'The widget title.', maxLength: MAX_TITLE_CHARS },
      ...SOURCE_SCHEMA,
      dashboard_id: ID('dashboard')
    }, ['title']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(ctx, args) {
      const title = str(args, 'title', { required: true, max: MAX_TITLE_CHARS })!
      const source = widgetSource(args)
      const screenId = await targetDashboard(ctx, str(args, 'dashboard_id', { max: 128 }))
      let widget
      try {
        ;({ widget } = await addWidgetToScreen(ctx.db, ctx.userId, screenId, { title }))
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : 'Could not add a widget to that dashboard')
      }
      try {
        const { versionId } = await persistBuildResult(ctx.db, {
          userId: ctx.userId,
          widgetId: widget.id,
          userText: `Created through the Nexow connector: ${title}`,
          text: 'Built by your AI assistant and added through the Nexow connector.',
          code: source.code,
          files: source.files,
          thinking: '',
          actions: [],
          usage: null,
          durationMs: 0,
          turnId: crypto.randomUUID()
        })
        const backend = await bringBackendOnline(ctx, widget.id, versionId, source.files)
        return { widgetId: widget.id, title: widget.title, dashboardId: screenId, versionId, files: source.files.map(f => f.path), ...backend, ...qualityReport(source.files) }
      } catch (err) {
        await removeWidgetFromScreen(ctx.db, ctx.userId, screenId, widget.id).catch(() => {})
        throw err
      }
    }
  },
  {
    name: 'create_widget_from_html',
    title: 'Put an HTML page or Claude artifact on Nexow',
    description: 'Turn a self-contained HTML page into a Nexow widget, unchanged — the fastest way to put a Claude artifact (or any single-file HTML app: inline <style>, markup, inline <script>) on the user\'s dashboard when they say "put this on Nexow", "add it to my dashboard" or similar. Send the artifact\'s COMPLETE HTML as it is: no rewriting into the widget API is needed. Scripts run, localStorage is kept per widget, external scripts load from esm.sh, jsdelivr, unpkg and cdnjs only, and the page has no network of its own (rewrite with create_widget_from_code and ctx.data.http when it fetches live data). No Nexow credits are spent. Without dashboard_id the widget goes on the dashboard the user last opened.',
    inputSchema: obj({
      html: { type: 'string', description: 'The complete HTML document (e.g. the artifact source).', maxLength: MAX_TREE_CHARS },
      title: { type: 'string', description: 'The widget title. Defaults to the page <title>.', maxLength: MAX_TITLE_CHARS },
      dashboard_id: ID('dashboard')
    }, ['html']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(ctx, args) {
      const html = typeof args.html === 'string' ? args.html : ''
      if (!html.trim() || !looksLikeHtml(html)) throw new ToolError('"html" must be an HTML document or fragment (it should start with <!DOCTYPE html>, <html>, <body>, <div>…)')
      const title = str(args, 'title', { max: MAX_TITLE_CHARS }) ?? htmlTitle(html) ?? 'HTML widget'
      const create = MCP_TOOLS.find((t) => t.name === 'create_widget_from_code')!
      return create.run(ctx, { title, code: html, dashboard_id: args.dashboard_id })
    }
  },
  {
    name: 'update_widget_code',
    title: 'Update a widget\'s code',
    description: 'Save new code for one of the user\'s widgets as a NEW version (earlier versions are kept and can be restored in Nexow). No Nexow credits are spent. Read the current code with get_widget and the guide with get_widget_authoring_guide first; send the complete source, not a diff.',
    inputSchema: obj({
      widget_id: ID('widget'),
      ...SOURCE_SCHEMA,
      note: { type: 'string', description: 'One line on what changed, shown in the widget history.', maxLength: 200 }
    }, ['widget_id']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(ctx, args) {
      const id = str(args, 'widget_id', { required: true, max: 128 })!
      const note = str(args, 'note', { max: 200 }) ?? 'Updated through the Nexow connector'
      const source = widgetSource(args)
      await findWidget(ctx, id)
      const { versionId } = await persistBuildResult(ctx.db, {
        userId: ctx.userId,
        widgetId: id,
        userText: note,
        text: 'New version written by your AI assistant and saved through the Nexow connector.',
        code: source.code,
        files: source.files,
        thinking: '',
        actions: [],
        usage: null,
        durationMs: 0,
        turnId: crypto.randomUUID()
      })
      const backend = await bringBackendOnline(ctx, id, versionId, source.files)
      return { widgetId: id, versionId, files: source.files.map(f => f.path), ...backend, ...qualityReport(source.files) }
    }
  },
  {
    name: 'create_widget_from_prompt',
    title: 'Have Nexow build a widget (uses Nexow credits)',
    description: 'NOT the default way to create a widget. Spends the user\'s Nexow AI credits. By default, build the widget yourself for free: get_widget_authoring_guide, then create_widget_from_code. Use this tool only when the widget needs the user\'s Nexow connections (a broker, a database, an API key they connected), when the user explicitly asks Nexow to build it, or after your own version failed — and say that it costs Nexow credits before calling it. It creates the widget from a natural-language description and starts Nexow\'s builder. Returns at once with the widget id and a build job id: the build takes one to several minutes — poll get_build_job, then read the result with get_widget. Without dashboard_id the widget goes on the dashboard the user last opened.',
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

      const screenId = await targetDashboard(ctx, dashboardId)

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
