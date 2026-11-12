// "Home screen widget" on a widget's menu: which widget the preview sheet is
// for, and its glance read from the owner's docs (collection `glance`, the
// row the phone's home screen widget draws). Shared state so the menu opens it
// and the sheet, mounted once in AppWorkspace, shows it.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Glance } from '~/native/glanceContract'
import { isCloudMode } from '~/sync/mode'

export interface HomeWidgetTarget {
  widgetId: string
  title: string
}

export function useHomeWidgetPreview() {
  const target = useState<HomeWidgetTarget | null>('nexow-home-widget-target', () => null)
  const db = useSupabaseClient() as unknown as SupabaseClient
  const auth = useAuth()

  function start(next: HomeWidgetTarget): void {
    target.value = next
  }
  function close(): void {
    target.value = null
  }

  /** The stored glance, or null when the widget publishes none (or it can't be read). */
  async function loadGlance(widgetId: string): Promise<Glance | null> {
    if (!isCloudMode()) return null
    const owner = auth.userId.value
    if (!owner) return null
    try {
      const { data, error } = await db
        .from('user_docs')
        .select('data, deleted')
        .eq('user_id', owner)
        .eq('collection', 'glance')
        .eq('doc_id', widgetId)
        .maybeSingle()
      const row = data as { data: unknown, deleted: boolean } | null
      if (error || !row || row.deleted || !row.data || typeof row.data !== 'object') return null
      return row.data as Glance
    } catch {
      return null
    }
  }

  return { target, start, close, loadGlance }
}
