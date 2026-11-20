// The Marketplace's Templates tab, as state: the registry's catalogue
// (app/marketplace/widgetTemplates.ts), whether it is on its way, and whether the last
// read failed.
//
// The catalogue is public and the same for every account, so it is kept for the
// session (useState): the tab opens on what was last read and the server's answer
// replaces it when it lands — the phone app does the same with its device cache. A
// catalogue already on screen STAYS there when a re-read fails; the error state is for
// having nothing to show at all.

import { fetchTemplateCatalogue, type WidgetTemplate } from '~/marketplace/widgetTemplates'
import type { Database } from '~/types/database.types'

export function useWidgetTemplates() {
  const supabase = useSupabaseClient<Database>()
  const templates = useState<WidgetTemplate[] | null>('nexow-widget-templates', () => null)
  const loading = ref(false)
  const failed = ref(false)

  // Only the newest read may write: Retry pressed twice must not let the slower
  // answer land last.
  let seq = 0

  /** Read the registry. Never throws — the outcome is `templates` / `failed`. */
  async function load(): Promise<void> {
    const ticket = ++seq
    loading.value = true
    try {
      const fresh = await fetchTemplateCatalogue(supabase)
      if (ticket !== seq) return
      templates.value = fresh
      failed.value = false
    } catch {
      if (ticket !== seq) return
      failed.value = templates.value === null
    } finally {
      if (ticket === seq) loading.value = false
    }
  }

  return { templates, loading, failed, load }
}
