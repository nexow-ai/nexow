import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { effectScope } from 'vue'
import { getWidgetRecord } from '~/widgets/db'
import { isCloudMode } from '~/sync/mode'
import { widgetCollabId } from '~/sync/collabRouting'
import type { MobilePersistencePayload } from '~/widgets/mobilePersistence/client'
import { flushWidgetOutbox, hasUnacknowledgedWidgetWrites } from '~/sync/outbox'

export interface DesktopWidgetPersistenceContext {
  ownerId: string
  token: () => string | null
  readPayload: () => Promise<MobilePersistencePayload>
  assertCurrent: () => void
}

function sessionNetworkFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const failure = error as { name?: string, message?: string, status?: number }
  return failure.name === 'AuthRetryableFetchError'
    || failure.status === 0
    || (error instanceof TypeError && /fetch|network|offline|load failed|connection|timed?\s*out/i.test(failure.message ?? ''))
}

/** Only a temporary transport/server outage authorizes a previously validated
 * journal fallback. Revocation, deletion and malformed successful payloads do not. */
/** A preview's synthetic id (`community:<post>`, `<asset>:page`): it has a colon,
 *  which no account widget id has and the server's id check refuses. */
export function isSyntheticPreviewId(id: string): boolean {
  return id.includes(':')
}

export function canUseWidgetJournalOffline(error: unknown): boolean {
  if (sessionNetworkFailure(error)) return true
  if (!error || typeof error !== 'object') return false
  const failure = error as { name?: string; statusCode?: number; status?: number }
  const status = Number(failure.statusCode ?? failure.status ?? 0)
  return status >= 500 || (status === 0 && failure.name === 'FetchError')
}

function validatedPayload(raw: unknown, widgetId: string): MobilePersistencePayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Saved widget data could not be loaded.')
  const payload = raw as Partial<MobilePersistencePayload> & { id?: unknown }
  if (payload.id != null && payload.id !== widgetId) throw new Error('The saved data belongs to another widget.')
  if (payload.persistenceLoaded !== true || !payload.state || typeof payload.state !== 'object' || Array.isArray(payload.state)
    || !(payload.stateRevision === null || typeof payload.stateRevision === 'string')
    || !payload.storeRevisions || typeof payload.storeRevisions !== 'object' || Array.isArray(payload.storeRevisions)
    || !Array.isArray(payload.storeItems)) throw new Error('Saved widget data has not finished loading. Retry before editing it.')
  for (const revision of Object.values(payload.storeRevisions)) {
    if (typeof revision !== 'string' || !revision) throw new Error('A saved widget data revision is missing.')
  }
  const keys = new Set<string>()
  for (const item of payload.storeItems) {
    if (!item || typeof item.key !== 'string' || !item.key || item.widgetId !== widgetId || keys.has(item.key)
      || !Object.hasOwn(payload.storeRevisions, item.key)) throw new Error('A saved widget item or its revision is missing.')
    keys.add(item.key)
  }
  return payload as MobilePersistencePayload
}

/** A private desktop widget uses the same authoritative revision baseline as
 * mobile. A stale workspace cache alone must never authorize empty defaults. */
export function useDesktopWidgetPersistence(options: { autoDispose?: boolean } = {}) {
  const auth = useAuth()
  const client = useSupabaseClient() as unknown as SupabaseClient
  let epoch = 0
  let disposed = false
  let accessToken: string | null = null
  let tokenOwner: string | null = null

  const invalidate = () => { epoch++; accessToken = null; tokenOwner = null }
  // Explicitly managed contexts may outlive their component while accepted
  // writes drain. Keep observing identity changes during that final barrier.
  const observers = effectScope(true)
  observers.run(() => watch([auth.userId, () => isCloudMode()], invalidate, { flush: 'sync' }))
  const subscription = client.auth.onAuthStateChange((event, session) => {
    if (disposed) return
    // Do not call Supabase from this callback: it executes inside the auth lock.
    if (event === 'SIGNED_OUT' || (session && session.user.id !== auth.userId.value)) { invalidate(); return }
    if (session && isCloudMode() && session.user.id === auth.userId.value) {
      tokenOwner = session.user.id
      accessToken = session.access_token || null
    }
  }).data.subscription

  function dispose() {
    if (disposed) return
    disposed = true
    invalidate()
    observers.stop()
    subscription.unsubscribe()
  }
  // The widget bridge drains accepted edits after component teardown starts;
  // that caller explicitly releases this context once its checkpoint settles.
  if (options.autoDispose !== false && getCurrentScope()) onScopeDispose(dispose)

  async function resolve(widgetId: string): Promise<DesktopWidgetPersistenceContext | null> {
    if (disposed || !isCloudMode() || !auth.userId.value || !widgetId || widgetCollabId(widgetId)) return null
    // Previews run under synthetic ids (`community:<post>`, `<asset>:page`) that
    // only ever live in this browser. The server refuses them (400 "Invalid widget
    // id"), and asking turned every shared preview into a "saved data could not be
    // restored" notice — in the feed, the catalogue and the try stage alike.
    if (isSyntheticPreviewId(widgetId)) return null
    const ownerId = auth.userId.value
    const started = epoch
    const assertCurrent = () => {
      if (disposed || epoch !== started || !isCloudMode() || auth.userId.value !== ownerId) {
        throw new Error('The widget account or storage mode changed. Reload it before editing.')
      }
    }
    const record = await getWidgetRecord(widgetId)
    assertCurrent()
    if (!record || record.widgetId !== widgetId) return null

    async function currentSession(): Promise<Session> {
      assertCurrent()
      let result: Awaited<ReturnType<typeof client.auth.getSession>>
      try {
        result = await client.auth.getSession()
      } catch (error) {
        assertCurrent()
        // A stale auth ref must not keep an already-issued context authorized
        // after an authoritative session failure. Only network failures permit
        // the owner-scoped offline journal fallback.
        if (!sessionNetworkFailure(error)) invalidate()
        else { accessToken = null; tokenOwner = null }
        throw error
      }
      assertCurrent()
      const { data, error } = result
      if (error) {
        if (!sessionNetworkFailure(error)) invalidate()
        else { accessToken = null; tokenOwner = null }
        throw error
      }
      const session = data.session
      if (!session || session.user.id !== ownerId || !session.access_token) {
        invalidate()
        throw new Error('Sign in to the widget’s account before editing its saved data.')
      }
      tokenOwner = session.user.id
      accessToken = session.access_token
      return session
    }
    try {
      await currentSession()
    } catch (error) {
      if (!sessionNetworkFailure(error)) throw error
      assertCurrent()
      // The caller may open an already-authoritative owner-scoped journal while
      // offline. No bearer and no empty seed are invented for that fallback.
      accessToken = null; tokenOwner = null
    }
    assertCurrent()
    return {
      ownerId,
      assertCurrent,
      token: () => {
        try { assertCurrent() } catch { return null }
        return tokenOwner === ownerId ? accessToken : null
      },
      async readPayload() {
        const session = await currentSession()
        if (hasUnacknowledgedWidgetWrites(widgetId)) {
          const committed = await flushWidgetOutbox(widgetId, ownerId)
          assertCurrent()
          if (!committed) throw new TypeError('A connection is needed to finish saving this widget before opening it.')
        }
        const raw = await $fetch<unknown>(`/api/mobile/widgets/${encodeURIComponent(widgetId)}/embed`, {
          headers: { authorization: `Bearer ${session.access_token}` }
        })
        assertCurrent()
        return validatedPayload(raw, widgetId)
      }
    }
  }
  return { resolve, dispose }
}
