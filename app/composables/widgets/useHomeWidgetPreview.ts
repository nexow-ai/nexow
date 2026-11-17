// "Home screen widget" on a widget's menu: which widget the preview sheet is
// for, and its glance read from the owner's docs (collection `glance`, the
// row the phone's home screen widget draws). Shared state so the menu opens it
// and the sheet, mounted once in AppWorkspace, shows it.
import type { SupabaseClient } from '@supabase/supabase-js'
import { GLANCE_VERSION, normalizeGlance, type Glance } from '~/native/glanceContract'
import { isCloudMode } from '~/sync/mode'

export interface HomeWidgetTarget {
  widgetId: string
  title: string
}

export function useHomeWidgetPreview() {
  const target = useState<HomeWidgetTarget | null>('nexow-home-widget-target', () => null)
  const db = useSupabaseClient() as unknown as SupabaseClient
  const auth = useAuth()
  const unavailableReason = computed(() => !isCloudMode() ? 'local' : !auth.userId.value ? 'signedOut' : null)
  const contextVersion = ref(0)

  // A monotonic version also rejects an old A response after A → B → A. A
  // final owner-id comparison alone would let that response through.
  watch([auth.userId, () => isCloudMode()], () => { contextVersion.value++ }, { flush: 'sync' })

  function start(next: HomeWidgetTarget): void {
    target.value = next
  }
  function close(): void {
    target.value = null
  }

  /** A validated stored glance, or null when none is usable. Read failures throw. */
  async function loadGlance(widgetId: string): Promise<Glance | null> {
    if (unavailableReason.value) return null
    const owner = auth.userId.value
    const context = contextVersion.value
    const { data, error } = await db
      .from('user_docs')
      .select('data, deleted')
      .eq('user_id', owner)
      .eq('collection', 'glance')
      .eq('doc_id', widgetId)
      .maybeSingle()
    if (context !== contextVersion.value) return null
    if (error) throw error
    const row = data as { data: unknown, deleted: boolean } | null
    if (!row || row.deleted || !row.data || typeof row.data !== 'object' || Array.isArray(row.data)) return null
    const raw = row.data as Record<string, unknown>
    // normalizeGlance is the publication validator and stamps its second
    // argument. Require the stored envelope first and preserve its original
    // server timestamp, so reading old data never makes it appear fresh.
    if (raw.v !== GLANCE_VERSION || typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt) || raw.updatedAt <= 0) return null
    const result = normalizeGlance(raw, raw.updatedAt)
    return result.ok ? result.glance : null
  }

  return { target, start, close, loadGlance, unavailableReason, contextVersion }
}
