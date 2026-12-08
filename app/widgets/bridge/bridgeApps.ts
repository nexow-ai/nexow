// ctx.backend / ctx.app / ctx.db / ctx.realtime — the host half of the APP side of a
// widget that ships app.json + backend/. One per bridge (per running iframe);
// useWidgetBridge merges `handlers` into its dispatch map and drives the channels
// through pause, resume, a fresh document and dispose. The pure decisions (target
// resolution, reply mapping, query planning) live in ~/widgets/apps/bridgeReplies.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { getWidgetRecord } from '~/widgets/db'
import type { useAuth } from '~/composables/account/useAuth'
import type { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useWidgetAppChannels, type WidgetAppChannelHandle } from '~/composables/widgets/useWidgetAppChannels'
import { useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'
import type { WidgetAppTargetInfo } from '~/widgets/sandbox'
import {
  appMeFromResponse,
  appMembersFromResponse,
  backendNotDeployedLog,
  backendReply,
  checkAppPublish,
  EMPTY_DB_PAGE,
  isValidChannelName,
  membersMayPublish,
  pageFromRows,
  planDbQuery,
  resolveAppTarget as resolveAppTargetFrom,
  UNREACHABLE_REPLY,
  type AppTargetResolution,
  type BridgeReply,
  type WidgetAppMemberRow
} from '~/widgets/apps/bridgeReplies'
import { appManifestOf, isAppWidget } from '~/widgets/apps/tree'
import { postJson, type BridgeContext, type BridgeHandlers } from '~/widgets/bridge/helpers'

export function createBridgeApps(ctx: BridgeContext, deps: {
  auth: ReturnType<typeof useAuth>
  orderConfirm: ReturnType<typeof useOrderConfirm>
  supabase: SupabaseClient<Database>
  /** Display title for the app-join consent modal (shared with ctx.room). */
  widgetTitle: () => string
}) {
  const { opts, post, shared } = ctx
  const { auth, orderConfirm, supabase, widgetTitle } = deps

  // ── ctx.backend / ctx.app / ctx.db / ctx.realtime ─────────────────────────
  // The APP side of a widget that ships app.json + backend/. Same ownership
  // model as ctx.room: the registry and the consent gate are captured here in
  // setup context; the handlers below run from postMessage events.
  const appChannels = useWidgetAppChannels()
  const deployAttempts = useWidgetDeployAttempts()

  // Which deployment this copy talks to, resolved ONCE per document and cached
  // as a promise so a burst of first calls shares one lookup. Dropped on
  // 'ready' (a fresh document after a redeploy must see the new target) and
  // when nothing is deployed yet — briefly, so a widget polling an app its
  // author is deploying right now picks the deployment up without a reload,
  // while one that will never be deployed is not asking the server per call.
  let appTargetPromise: Promise<AppTargetResolution> | null = null
  let appTargetMissAt = 0
  const APP_TARGET_MISS_TTL_MS = 30_000
  // Per document: a widget polling an undeployed backend logs this once, not per poll.
  let backendMissLogged = false

  /** The reply stays the documented empty value (the widget renders its empty state);
   *  this is what tells the host and the builder why it was empty. */
  function noteBackendMissing(surface: 'ctx.db.query' | 'ctx.backend.call', name: string): void {
    opts.onBackendMissing?.()
    // A build's deploy is on its way: the widget booted first, and will re-render when it lands.
    // Logged as an error, this would read as a fault in the code the builder just wrote.
    if (deployAttempts.attempts.value[opts.widgetId()]?.state === 'deploying') return
    if (backendMissLogged) return
    backendMissLogged = true
    opts.onLog({ level: 'error', message: backendNotDeployedLog(surface, name, isAppWidget(opts.files())), time: Date.now() })
  }
  let appJoinConsentInflight: Promise<boolean> | null = null

  // Where this app's public routes live, on the HOST's origin. The widget runs on a sandbox
  // origin, so a share link it built itself pointed at the sandbox and answered nothing.
  const publicUrls = new Map<string, Promise<string | null>>()
  function appPublicUrl(t: AppTargetResolution): Promise<string | null> {
    if (!t.deploymentId || !t.lineageId) return Promise.resolve(null)
    const key = `${t.target}:${t.deploymentId}`
    let p = publicUrls.get(key)
    if (!p) {
      p = postJson<{ path: string | null }>('/api/widgets/apps/public-url', { lineageId: t.lineageId, own: t.target === 'own' })
        .then((r) => (typeof r?.path === 'string' && r.path.startsWith('/') ? `${window.location.origin}${r.path}` : null))
        .catch(() => {
          publicUrls.delete(key)
          return null
        })
      publicUrls.set(key, p)
    }
    return p
  }

  function resolveAppTarget(): Promise<AppTargetResolution> {
    if (appTargetPromise && (appTargetMissAt === 0 || Date.now() - appTargetMissAt < APP_TARGET_MISS_TTL_MS)) {
      return appTargetPromise
    }
    appTargetMissAt = 0
    const p = (async (): Promise<AppTargetResolution> => {
      let record: Awaited<ReturnType<typeof getWidgetRecord>> | null = null
      try {
        record = await getWidgetRecord(opts.widgetId())
      } catch {
        record = null
      }
      const lineageId = opts.lineageId?.() ?? record?.lineage?.id ?? null
      const resolved = await resolveAppTargetFrom(record?.app ?? null, lineageId, async (lid) => {
        return await postJson<{ deploymentId: string | null; live: boolean }>('/api/widgets/apps/resolve', { lineageId: lid })
      })
      if (!resolved.deploymentId) appTargetMissAt = Date.now()
      return resolved
    })()
    appTargetPromise = p
    return p
  }

  // The viewer's ACTIVE membership of the target, cached per document like the
  // target: ctx.realtime.publish and .presence ask on every call and the answer
  // rarely changes. A "not a member" answer is re-asked after the same miss TTL
  // (they may join in another tab); a successful ctx.app.join() drops it at once.
  // RLS on realtime.messages is the real gate — this only keeps a non-member's
  // send from reporting true.
  let appMemberPromise: Promise<WidgetAppMemberRow | null> | null = null
  let appMemberMissAt = 0

  function resolveAppMember(t: AppTargetResolution): Promise<WidgetAppMemberRow | null> {
    if (appMemberPromise && (appMemberMissAt === 0 || Date.now() - appMemberMissAt < APP_TARGET_MISS_TTL_MS)) {
      return appMemberPromise
    }
    appMemberMissAt = 0
    const p: Promise<WidgetAppMemberRow | null> = appPost('/api/widgets/apps/me', { lineageId: t.lineageId, target: t.target })
      .then((raw) => {
        const me = appMeFromResponse(raw)
        return me && me.status === 'active' ? me : null
      })
      .catch(() => null)
      .then((me) => {
        if (!me && appMemberPromise === p) appMemberMissAt = Date.now()
        return me
      })
    appMemberPromise = p
    return p
  }

  /** POST one of the /api/widgets/apps/* routes with the viewer's session. A
   *  body that carries the `{ ok, … }` contract is handed back whatever the
   *  status (the route may say ok:false with a 4xx); anything else that is not
   *  2xx throws, which the callers map to "backend unreachable". */
  async function appPost(path: string, body: Record<string, unknown>): Promise<unknown> {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    const text = await res.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null
    }
    if (parsed && typeof parsed === 'object' && 'ok' in (parsed as Record<string, unknown>)) return parsed
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return parsed
  }

  /** The channels the manifest of the tree this document runs declares, when it
   *  is an app. Used only to short-circuit a subscribe to an undeclared channel
   *  and a publish/presence on one not open to members — RLS is the real gate;
   *  this keeps a typo from opening a socket that will never deliver. */
  function manifestChannels(): Record<string, { publish?: string }> | null {
    try {
      const parsed = appManifestOf(opts.files())
      if (!parsed?.ok) return null
      return parsed.manifest.channels ?? {}
    } catch {
      return null
    }
  }

  function declaredChannels(): Set<string> | null {
    const channels = manifestChannels()
    return channels ? new Set(Object.keys(channels)) : null
  }

  /** The "join this app" consent gating ctx.app.join(). Single-flight so a
   *  burst of join() calls raises one modal. An existing member skips it: the
   *  server already knows them, and re-asking would be the annoying kind of
   *  safe. */
  function ensureAppJoinConsent(t: AppTargetResolution): Promise<boolean> {
    if (appJoinConsentInflight) return appJoinConsentInflight
    appJoinConsentInflight = (async () => {
      try {
        const me = appMeFromResponse(await appPost('/api/widgets/apps/me', { lineageId: t.lineageId, target: t.target }))
        if (me && me.status === 'active') return true
        if (shared.roomDisposed) return false
        let appName: string | null = null
        try {
          const parsed = appManifestOf(opts.files())
          appName = parsed?.ok ? parsed.manifest.name : null
        } catch {
          appName = null
        }
        let ownerName: string | null = null
        if (t.target === 'canonical') {
          try {
            const record = await getWidgetRecord(opts.widgetId())
            ownerName = record?.lineage?.originAuthorUsername ?? null
          } catch {
            ownerName = null
          }
        }
        return await orderConfirm.requestOrderConfirm({
          kind: 'appJoin',
          widgetTitle: widgetTitle(),
          appName,
          ownerName
        })
      } finally {
        appJoinConsentInflight = null
      }
    })()
    return appJoinConsentInflight
  }

  // Channels the CURRENT document asked for (by name) and the handles actually
  // held. Mirrors roomWanted/roomHandle: pauseData releases every handle but
  // keeps the wanted sets, resumeData re-acquires them, dispose drops both. The
  // roomPaused/roomDisposed latches are shared — they describe the bridge, not
  // the room. A channel is held while ANY of three reasons wants it: the frame
  // subscribed (appWanted), asked for its roster (appPresenceWanted), or sent on
  // it (appPublishWanted — kept until the document goes, so the next send does
  // not pay a join). appPresenceLive marks the channels where this viewer is
  // actually presented; roster pushes reach the frame only for those.
  const appWanted = new Set<string>()
  const appPresenceWanted = new Set<string>()
  const appPublishWanted = new Set<string>()
  const appPresenceLive = new Set<string>()
  const appHandles = new Map<string, WidgetAppChannelHandle>()

  function appChannelWanted(channel: string): boolean {
    return appWanted.has(channel) || appPresenceWanted.has(channel) || appPublishWanted.has(channel)
  }

  function acquireAppChannel(channel: string): Promise<WidgetAppChannelHandle | null> {
    if (shared.roomDisposed || shared.roomPaused || !appChannelWanted(channel)) return Promise.resolve(null)
    const held = appHandles.get(channel)
    if (held) return Promise.resolve(held)
    return resolveAppTarget().then((t) => {
      if (!t.deploymentId) return null
      if (shared.roomDisposed || shared.roomPaused || !appChannelWanted(channel)) return null
      const existing = appHandles.get(channel)
      if (existing) return existing
      const handle = appChannels.acquire(t.deploymentId, channel, {
        onEvent: (event, payload, from, at) => {
          if (appWanted.has(channel)) post({ type: 'realtime:event', channel, event, payload, from, at })
        },
        onMembers: (members) => {
          if (appPresenceLive.has(channel)) post({ type: 'realtime:roster', channel, members })
        }
      })
      appHandles.set(channel, handle)
      return handle
    })
  }

  function releaseAppChannel(channel: string): void {
    appPresenceLive.delete(channel)
    appHandles.get(channel)?.release()
    appHandles.delete(channel)
  }

  function releaseAllAppChannels(): void {
    appPresenceLive.clear()
    for (const handle of appHandles.values()) handle.release()
    appHandles.clear()
  }

  /** Forget every channel the document asked for and release what is held (dispose). */
  function dropAppChannels(): void {
    appWanted.clear()
    appPresenceWanted.clear()
    appPublishWanted.clear()
    releaseAllAppChannels()
  }

  /** A fresh document: drop its channels, the cached deployment target and membership,
   *  and the once-per-document "not deployed" log. */
  function resetAppDocument(): void {
    dropAppChannels()
    appTargetPromise = null
    appMemberPromise = null
    backendMissLogged = false
  }

  /** resumeData's half for the app: re-acquire the channels the document held before the
   *  pause, and re-evaluate its presence. */
  function resumeAppChannels(): void {
    for (const channel of new Set([...appWanted, ...appPublishWanted])) void acquireAppChannel(channel)
    for (const channel of appPresenceWanted) void startPresence(channel)
  }

  /** Present this viewer on `channel` and start pushing its roster — only on a
   *  channel the manifest opens to members (the insert policy presence needs)
   *  and only for an active member. Anything else answers the frame `[]` once
   *  and tracks nothing; the channel stays WANTED, so a later ctx.app.join() or
   *  a resume re-evaluates it. */
  async function startPresence(channel: string): Promise<void> {
    const none = () => post({ type: 'realtime:roster', channel, members: [] })
    if (!auth.isAuthenticated.value || !membersMayPublish(manifestChannels(), channel)) return none()
    const t = await resolveAppTarget()
    if (!t.deploymentId || !t.lineageId) return none()
    const me = await resolveAppMember(t)
    if (!me) return none()
    if (shared.roomDisposed || shared.roomPaused || !appPresenceWanted.has(channel)) return
    const handle = await acquireAppChannel(channel)
    if (!handle || !appPresenceWanted.has(channel) || appPresenceLive.has(channel)) return
    appPresenceLive.add(channel)
    handle.track({ id: me.id, username: me.username, name: me.name, avatarUrl: me.avatarUrl })
    post({ type: 'realtime:roster', channel, members: handle.members() })
  }

  const handlers: Pick<
    BridgeHandlers,
    | 'backend:call'
    | 'app:request'
    | 'db:query'
    | 'realtime:subscribe'
    | 'realtime:unsubscribe'
    | 'realtime:publish'
    | 'realtime:presence'
    | 'realtime:unpresence'
  > = {
    'backend:call'(m) {
      // ctx.backend.call — one named route of the widget's OWN backend, called
      // through /api/widgets/apps/call with the viewer's session (the sandbox
      // has no cookies; same reason ctx.api lives here). The widget names the
      // ROUTE only: which deployment answers is the host's decision.
      //
      // Reply envelope (plan C3): `{ ok:true, result }` resolves — including a
      // null result for the environmental states (signed out, nothing deployed,
      // the route refused this viewer); `{ ok:false, error }` rejects in the
      // sandbox with the backend's own message, so an author bug reaches the
      // Logs tab. A network/HTTP failure is a rejection too ('backend
      // unreachable'): the widget asked and got no answer, which it must render.
      const reqId = m.reqId
      const name = typeof m.name === 'string' ? m.name.trim() : ''
      Promise.resolve()
        .then(async (): Promise<BridgeReply> => {
          if (!name || name.length > 64) return { ok: false, error: 'ctx.backend.call: a route name is required' }
          if (!auth.isAuthenticated.value) return { ok: true, result: null }
          const t = await resolveAppTarget()
          if (!t.deploymentId || !t.lineageId) {
            noteBackendMissing('ctx.backend.call', name)
            return { ok: true, result: null }
          }
          let input: unknown = null
          try {
            input = m.input === undefined ? null : JSON.parse(JSON.stringify(m.input))
          } catch {
            return { ok: false, error: 'ctx.backend.call: input must be JSON-serializable' }
          }
          let raw: unknown
          try {
            raw = await appPost('/api/widgets/apps/call', { lineageId: t.lineageId, target: t.target, name, input })
          } catch {
            return UNREACHABLE_REPLY
          }
          // A row exists but is paused or failed: the route answers null all the same.
          if ((raw as { reason?: unknown } | null)?.reason === 'notDeployed') noteBackendMissing('ctx.backend.call', name)
          return backendReply(raw)
        })
        .catch((): BridgeReply => UNREACHABLE_REPLY)
        .then((reply) => post({ type: 'backend:response', reqId, ...reply }))
    },
    'app:request'(m) {
      // ctx.app — membership. `target` never leaves the host; me/join/members go
      // to /api/widgets/apps/* with the viewer's session. Environmental states
      // resolve null/false/[]; a failed request rejects as unreachable.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
      Promise.resolve()
        .then(async (): Promise<BridgeReply> => {
          if (method !== 'me' && method !== 'join' && method !== 'members' && method !== 'target') {
            return { ok: false, error: `ctx.app: unknown method '${method}'` }
          }
          const t = await resolveAppTarget()
          if (method === 'target') {
            const info: WidgetAppTargetInfo = { target: t.target, deploymentId: t.deploymentId, live: t.live, publicUrl: await appPublicUrl(t) }
            return { ok: true, result: info }
          }
          const empty: BridgeReply = { ok: true, result: method === 'members' ? [] : method === 'join' ? false : null }
          if (!auth.isAuthenticated.value || !t.deploymentId || !t.lineageId) return empty
          const base = { lineageId: t.lineageId, target: t.target }
          if (method === 'me') {
            return { ok: true, result: appMeFromResponse(await appPost('/api/widgets/apps/me', base)) }
          }
          if (method === 'join') {
            if (shared.roomDisposed) return empty
            if (!(await ensureAppJoinConsent(t))) return empty
            if (shared.roomDisposed) return empty
            const raw = await appPost('/api/widgets/apps/join', base) as { ok?: unknown } | null
            const joined = raw?.ok === true
            if (joined) {
              // A new member: the cached "not a member" answer is stale, and any
              // roster the frame asked for before joining can start now.
              appMemberPromise = null
              for (const channel of appPresenceWanted) {
                if (!appPresenceLive.has(channel)) void startPresence(channel)
              }
            }
            return { ok: true, result: joined }
          }
          // members
          const limit = typeof params.limit === 'number' && Number.isFinite(params.limit)
            ? Math.max(1, Math.min(200, Math.floor(params.limit)))
            : undefined
          const rows = await appPost('/api/widgets/apps/members', limit ? { ...base, limit } : base)
          return { ok: true, result: appMembersFromResponse(rows) }
        })
        .catch((): BridgeReply => UNREACHABLE_REPLY)
        .then((reply) => post({ type: 'app:response', reqId, ...reply }))
    },
    'db:query'(m) {
      // ctx.db.query — a bounded read of one app collection, run as an RLS-gated
      // select through the viewer's OWN Supabase client (no Nitro route, no
      // token): the collection's `read` policy decides what comes back. The DSL
      // is planned client-side first — a non-equality operator or a bad field is
      // a PROGRAM error (reject with the fix), not an empty page.
      const reqId = m.reqId
      Promise.resolve()
        .then(async (): Promise<BridgeReply> => {
          const planned = planDbQuery(m.collection, m.q)
          if (!planned.ok) return { ok: false, error: planned.error }
          const { plan } = planned
          if (!auth.isAuthenticated.value) return { ok: true, result: EMPTY_DB_PAGE }
          const t = await resolveAppTarget()
          if (!t.deploymentId) {
            noteBackendMissing('ctx.db.query', plan.collection)
            return { ok: true, result: EMPTY_DB_PAGE }
          }
          // widget_app_rows is not in the generated Database types yet (its
          // migration lands with the server half); a minimal builder shape
          // keeps this honest without `any`.
          interface RowsQuery {
            eq: (col: string, v: unknown) => RowsQuery
            contains: (col: string, v: unknown) => RowsQuery
            order: (col: string, o: { ascending: boolean }) => RowsQuery
            range: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
          }
          const table = (supabase as unknown as { from: (t: string) => { select: (cols: string) => RowsQuery } })
            .from('widget_app_rows')
          let q = table
            .select('id, data, created_by, created_at, updated_at')
            .eq('deployment_id', t.deploymentId)
            .eq('collection', plan.collection)
            .eq('deleted', false)
          for (const [field, value] of plan.eq) q = q.contains('data', { [field]: value })
          q = plan.sort ? q.order(plan.sort.column, { ascending: plan.sort.ascending }) : q.order('created_at', { ascending: false })
          const { data, error } = await q.range(plan.offset, plan.offset + plan.limit - 1)
          if (error) return { ok: false, error: error.message }
          return { ok: true, result: pageFromRows(data, plan) }
        })
        .catch((err): BridgeReply => ({ ok: false, error: String((err as Error)?.message ?? err) }))
        .then((reply) => post({ type: 'db:response', reqId, ...reply }))
    },
    'realtime:subscribe'(m) {
      // The widget registered its FIRST handler for a channel — acquire the
      // private per-(deployment, channel) topic. Passive: no consent to LISTEN,
      // RLS on realtime.messages decides what the socket may receive. An
      // undeclared channel is dropped here so a typo never opens a socket.
      const channel = m.channel
      if (!isValidChannelName(channel)) return
      const declared = declaredChannels()
      if (declared && !declared.has(channel)) return
      appWanted.add(channel)
      void acquireAppChannel(channel)
    },
    'realtime:unsubscribe'(m) {
      const channel = m.channel
      if (!isValidChannelName(channel)) return
      appWanted.delete(channel)
      if (!appChannelWanted(channel)) releaseAppChannel(channel)
    },
    'realtime:publish'(m) {
      // ctx.realtime.publish — a member's own event, sent on the same private
      // socket subscribe uses (acquired for this document if it is not held
      // yet), so the 0166 insert policy is what admits it server-side. The
      // envelope's `from` is this viewer's id: a claim, the room precedent.
      // Reply: true when sent; false (resolve) when it did not apply — signed
      // out, nothing deployed, not a member, a channel not open to members, a
      // paused widget, a socket that never joined; ok:false (reject) for a bad
      // event name or payload.
      const reqId = m.reqId
      const channel = m.channel
      const no: BridgeReply = { ok: true, result: false }
      Promise.resolve()
        .then(async (): Promise<BridgeReply> => {
          const checked = checkAppPublish(m.event, m.payload)
          if (!checked.ok) return { ok: false, error: checked.error }
          if (!isValidChannelName(channel) || !membersMayPublish(manifestChannels(), channel)) return no
          if (!auth.isAuthenticated.value || shared.roomDisposed || shared.roomPaused) return no
          const t = await resolveAppTarget()
          if (!t.deploymentId || !t.lineageId) return no
          const me = await resolveAppMember(t)
          if (!me || shared.roomDisposed || shared.roomPaused) return no
          appPublishWanted.add(channel)
          const handle = await acquireAppChannel(channel)
          if (!handle) return no
          return { ok: true, result: await handle.send(m.event as string, checked.payload, me.id) }
        })
        .catch((): BridgeReply => no)
        .then((reply) => post({ type: 'realtime:response', reqId, ...reply }))
    },
    'realtime:presence'(m) {
      // The widget registered its FIRST roster handler for a channel. Wanted
      // even when it cannot apply yet (not a member): startPresence answers []
      // and a later join or resume re-evaluates it.
      const channel = m.channel
      if (!isValidChannelName(channel)) return
      const declared = declaredChannels()
      if (declared && !declared.has(channel)) {
        post({ type: 'realtime:roster', channel, members: [] })
        return
      }
      appPresenceWanted.add(channel)
      void startPresence(channel)
    },
    'realtime:unpresence'(m) {
      const channel = m.channel
      if (!isValidChannelName(channel)) return
      appPresenceWanted.delete(channel)
      appPresenceLive.delete(channel)
      appHandles.get(channel)?.untrack()
      if (!appChannelWanted(channel)) releaseAppChannel(channel)
    }
  }

  return { handlers, releaseAllAppChannels, dropAppChannels, resetAppDocument, resumeAppChannels }
}
