// The DAO's people (GET /api/dao/people): the leaderboard by voting power, who voted
// today, badges and streaks. Public data, shared by every surface that shows faces.
// Module-level so the People section and the hero's "active today" read one copy.

import type { DaoPeople } from '~/dao/types'
import { daoFetch } from './useDao'

const data = ref<DaoPeople | null>(null)
const failed = ref(false)
let inflight: Promise<void> | null = null

export function useDaoPeople() {
  function load(): Promise<void> {
    inflight ??= daoFetch<DaoPeople>('/api/dao/people')
      .then((value) => {
        data.value = value
        failed.value = false
      })
      .catch(() => {
        // Keep the last board; a failed refresh must not blank it.
        failed.value = !data.value
      })
      .finally(() => { inflight = null })
    return inflight
  }

  return { data: computed(() => data.value), failed: readonly(failed), load }
}

/** Test hook. */
export function __resetDaoPeopleForTests(): void {
  data.value = null
  failed.value = false
  inflight = null
}
