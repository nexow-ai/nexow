// One roll for every camera widget on the page. Two widgets open at once have
// to show the same photos — a per-component list would save into one and leave
// the other looking empty until reload.
//
// A signed-in cloud account also publishes each new clip to the private
// camera-roll bucket and folds the account's other clips into this list.
// Privacy mode keeps the device copy only.
import { computed, effectScope, shallowRef, watch } from 'vue'
import type { Database } from '~/types/database.types'
import { isCloudMode } from '~/sync/mode'
import {
  deleteCameraRoll,
  getCameraRoll,
  listCameraRoll,
  putCameraRoll,
  setCameraRollStoragePath,
  __resetCameraRollDb,
  type CameraRollLimits,
  type CameraRollRecord,
  type CameraRollWrite,
  type NewCameraRollItem
} from '~/capture/cameraRoll'
import {
  listRemoteCameraRoll,
  publishCameraRollClip,
  removeCameraRollClip
} from '~/capture/cameraRollCloud'
import { notify } from '~/utils/notify'

export interface CameraRollView extends CameraRollRecord {
  url: string
  posterUrl: string | null
}

const items = shallowRef<CameraRollView[]>([])
let urls: string[] = []
let loaded = false

function revoke() {
  for (const url of urls) URL.revokeObjectURL(url)
  urls = []
}

function objectUrl(blob: Blob): string {
  try {
    const url = URL.createObjectURL(blob)
    urls.push(url)
    return url
  } catch {
    // A Blob from another realm (some test DOMs) fails `instanceof Blob`
    // inside createObjectURL. The bytes are still in the roll; the tile just
    // has nothing to paint until a browser that shares one Blob global.
    return ''
  }
}

function toView(row: CameraRollRecord): CameraRollView {
  const url = objectUrl(row.blob)
  const posterUrl = row.poster && row.poster.size > 0 ? objectUrl(row.poster) : null
  return { ...row, url, posterUrl: posterUrl || null }
}

let authApi: ReturnType<typeof useAuth> | null = null
let supabaseApi: ReturnType<typeof useSupabaseClient<Database>> | null = null
let accountWatchArmed = false

function armAccountWatch(): void {
  if (accountWatchArmed || !import.meta.client) return
  accountWatchArmed = true
  // Detached: the first camera widget must not take this watch with it when
  // it unmounts. Later widgets share the same roll.
  effectScope(true).run(() => {
    watch(
      () => `${authApi?.userId?.value ?? ''}:${authApi?.profile?.value?.storage_mode ?? ''}:${isCloudMode()}`,
      () => { void refreshCameraRoll() }
    )
  })
}

/**
 * The signed-in cloud account, or null when the clip must stay on the device.
 * Privacy mode and a profile that has not loaded yet both fail closed: a
 * missing storage_mode is not treated as cloud.
 */
function accountUserId(): string | null {
  const id = authApi?.userId?.value ?? null
  if (!id || !isCloudMode()) return null
  if (authApi?.profile?.value?.storage_mode !== 'cloud') return null
  return id
}

function whenProfileSettled(): Promise<void> {
  const auth = authApi
  if (!auth?.profileLoading.value) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = watch(auth.profileLoading, (loading) => {
      if (!loading) {
        stop()
        resolve()
      }
    }, { immediate: true })
  })
}

export async function refreshCameraRoll(): Promise<void> {
  try {
    const rows = await listCameraRoll()
    revoke()
    const local = rows.map(toView)
    const userId = accountUserId()
    const remote = userId && supabaseApi
      ? await listRemoteCameraRoll(supabaseApi, new Set(local.map((item) => item.id))).catch(() => [])
      : []
    const extras = remote.map((clip) => ({
      id: clip.id,
      kind: clip.kind,
      source: clip.source,
      filterId: clip.filterId,
      mime: clip.mime,
      blob: new Blob(),
      poster: null,
      width: clip.width,
      height: clip.height,
      durationMs: clip.durationMs,
      bytes: clip.bytes,
      createdAt: clip.createdAt,
      storagePath: clip.storagePath,
      url: clip.url,
      posterUrl: null
    }))
    items.value = [...local, ...extras].sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    /* a bad row must not blank the roll */
  }
}

async function publish(record: CameraRollRecord, failedTitle: string): Promise<void> {
  await whenProfileSettled()
  const userId = accountUserId()
  const client = supabaseApi
  if (!userId || !client) return
  const published = await publishCameraRollClip(
    client,
    userId,
    record,
    async () => !!(await getCameraRoll(record.id))
  )
  if (published.status === 'failed') {
    notify({ level: 'warn', title: failedTitle, source: 'capture', record: false })
    return
  }
  if (!published.path) return
  await setCameraRollStoragePath(record.id, published.path)
  await refreshCameraRoll()
}

export function useCameraRoll() {
  authApi = useAuth()
  supabaseApi = useSupabaseClient<Database>()
  const { t } = useI18n({ useScope: 'global' })
  armAccountWatch()
  if (import.meta.client && !loaded) {
    loaded = true
    void refreshCameraRoll()
  }

  const savesToAccount = computed(() => !!accountUserId())

  return {
    items,
    savesToAccount,
    refresh: refreshCameraRoll,
    async add(item: NewCameraRollItem, limits?: CameraRollLimits): Promise<CameraRollWrite> {
      const result = await putCameraRoll(item, limits)
      if (result.outcome === 'saved' && result.record) {
        await refreshCameraRoll()
        void publish(result.record, t('widget.camera.cloudFailed'))
      }
      return result.outcome
    },
    async remove(id: string): Promise<void> {
      const storagePath = items.value.find((item) => item.id === id)?.storagePath ?? null
      await deleteCameraRoll(id)
      const client = supabaseApi
      if (client && accountUserId()) {
        await removeCameraRollClip(client, id, storagePath).catch(() => {})
      }
      await refreshCameraRoll()
    }
  }
}

/** Test hook: forget the in-memory roll along with the database handle. */
export function __resetCameraRollForTests(): void {
  __resetCameraRollDb()
  revoke()
  items.value = []
  loaded = false
}
