// Dashboard sharing, owner side. Backed by the public `shared_screens` table
// (0092): one row per shared screen, keyed by the local dashboard id so
// republishing updates in place and the public URL stays stable. Reads/writes
// go straight through PostgREST under RLS (reads are world-visible, writes
// owner-only) — the useProfileBoards pattern.
//
// Publishing = captureScreen() (the marketplace join of geometry + active
// code) + a per-widget data-mode classification, + a frozen thumbnail for
// every widget that needs the owner's keys — that thumbnail is what a keyless
// visitor sees instead of a "Connect <venue>" error.

import type { Dashboard } from '~/composables/widgets/useDashboards'
import type { Database, Json } from '~/types/database.types'
import type { SharedScreenRow, SharedScreenWidgetMeta, SharedWidgetMeta } from '~/types/sharedScreens'
import { captureScreen } from '~/marketplace/capture'
import { detectWidgetShareMode, screenSlug } from '~/utils/share/sharedScreens'
import { scannableCode } from '~/widgets/files'
import { PROVIDERS } from '~/connections'
import { getThumbnail } from '~/widgets/db'
import { publicShareOrigin } from '~/utils/profile/publicUrl'

function message(err: { message?: string } | null, fallback: string): string {
  return err?.message?.trim() || fallback
}

export function useSharedScreens() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  /** The signed-in user's own shared rows (share modal + screen-tab indicators). */
  const shares = useState<SharedScreenRow[]>('nexow-shared-screens', () => [])
  const loaded = useState<string | null>('nexow-shared-screens-owner', () => null)
  const loading = ref(false)
  const publishing = ref(false)

  async function loadOwn(): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) {
      shares.value = []
      loaded.value = null
      return {}
    }
    if (loaded.value === uid) return {}
    loading.value = true
    try {
      const { data, error: err } = await supabase
        .from('shared_screens')
        .select('*')
        .eq('profile_id', uid)
        .order('created_at', { ascending: true })
      if (err) return { error: message(err, 'Could not load shared screens') }
      shares.value = data ?? []
      loaded.value = uid
      return {}
    } finally {
      loading.value = false
    }
  }

  function shareFor(screenId: string): SharedScreenRow | undefined {
    return shares.value.find((row) => row.screen_id === screenId)
  }

  /** Capture the publishable payload + per-widget viewer meta for a screen.
   *  Thumbnails come from the live capture store first (freshest), then the
   *  persisted thumbnail db, then a live capture attempt for mounted widgets. */
  async function buildShare(dashboard: Dashboard): Promise<
    | { payload: Json; widgetMeta: SharedScreenWidgetMeta }
    | { error: string }
  > {
    const payload = await captureScreen(dashboard)
    if (!payload) return { error: 'emptyScreen' }

    const thumbs = useWidgetThumbnails()
    const widgetMeta: SharedScreenWidgetMeta = {}
    await Promise.all(payload.widgets.map(async (w) => {
      // Scanned across the tree — see SharedWidgetTile: the mode this stamps is what the
      // public page trusts, so it must see every file the widget actually runs.
      const { mode, keyedVenues } = detectWidgetShareMode(scannableCode(w), (id) => PROVIDERS[id]?.requiresKey)
      const entry: SharedWidgetMeta = {
        mode,
        ...(keyedVenues.length ? { venues: keyedVenues } : {})
      }
      if (mode === 'snapshot') {
        // Payload refs are the live widget ids (capture keeps them), so the
        // thumbnail stores share the key space.
        const thumb = thumbs.thumbnailFor(w.ref)
          ?? (await getThumbnail(w.ref))?.dataUrl
          ?? await thumbs.captureThumbnailFor(w.ref, { settleMs: 400, maxWaitMs: 2500 })
        if (thumb) {
          entry.thumb = thumb
          entry.capturedAt = new Date().toISOString()
        }
      }
      widgetMeta[w.ref] = entry
    }))

    return { payload: payload as unknown as Json, widgetMeta }
  }

  /** Publish a screen for the first time. */
  async function share(dashboard: Dashboard): Promise<{ row?: SharedScreenRow; error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    publishing.value = true
    try {
      const built = await buildShare(dashboard)
      if ('error' in built) return { error: built.error }
      const slug = screenSlug(dashboard.name, new Set(shares.value.map((row) => row.slug)))
      const { data, error: err } = await supabase
        .from('shared_screens')
        .insert({
          profile_id: uid,
          screen_id: dashboard.id,
          slug,
          title: dashboard.name.trim().slice(0, 80) || slug,
          payload: built.payload,
          widget_meta: built.widgetMeta as unknown as Json
        })
        .select()
        .single()
      if (err || !data) return { error: message(err, 'Could not share the screen') }
      shares.value = [...shares.value, data]
      return { row: data }
    } finally {
      publishing.value = false
    }
  }

  /** Re-capture and update the shared copy in place (same slug, same URL). */
  async function republish(dashboard: Dashboard): Promise<{ row?: SharedScreenRow; error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const existing = shareFor(dashboard.id)
    if (!existing) return share(dashboard)
    publishing.value = true
    try {
      const built = await buildShare(dashboard)
      if ('error' in built) return { error: built.error }
      const { data, error: err } = await supabase
        .from('shared_screens')
        .update({
          title: dashboard.name.trim().slice(0, 80) || existing.title,
          payload: built.payload,
          widget_meta: built.widgetMeta as unknown as Json
        })
        .eq('id', existing.id)
        .select()
        .single()
      if (err || !data) return { error: message(err, 'Could not update the shared screen') }
      shares.value = shares.value.map((row) => (row.id === data.id ? data : row))
      return { row: data }
    } finally {
      publishing.value = false
    }
  }

  /** Stop sharing: delete the row — the public URL 404s immediately. */
  async function unshare(screenId: string): Promise<{ error?: string }> {
    const existing = shareFor(screenId)
    if (!existing) return {}
    const { error: err } = await supabase.from('shared_screens').delete().eq('id', existing.id)
    if (err) return { error: message(err, 'Could not stop sharing') }
    shares.value = shares.value.filter((row) => row.id !== existing.id)
    return {}
  }

  /** Absolute public URL of a shared row (what visitors open, what the owner
   *  previews — the same page, so preview IS the visitor view). */
  function publicUrlFor(row: SharedScreenRow): string {
    const username = auth.profile.value?.username
    if (!username) return ''
    const origin = publicShareOrigin() || (import.meta.client ? window.location.origin : '')
    return `${origin}/${username}/d/${row.slug}`
  }

  return {
    shares,
    loading,
    publishing,
    loadOwn,
    shareFor,
    share,
    republish,
    unshare,
    publicUrlFor
  }
}
