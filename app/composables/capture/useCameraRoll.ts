// One roll for every camera widget on the page. Two widgets open at once have
// to show the same photos — a per-component list would save into one and leave
// the other looking empty until reload.
import { shallowRef } from 'vue'
import {
  deleteCameraRoll,
  listCameraRoll,
  putCameraRoll,
  __resetCameraRollDb,
  type CameraRollLimits,
  type CameraRollRecord,
  type CameraRollWrite,
  type NewCameraRollItem
} from '~/capture/cameraRoll'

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

export async function refreshCameraRoll(): Promise<void> {
  try {
    const rows = await listCameraRoll()
    revoke()
    items.value = rows.map(toView)
  } catch {
    /* a bad row must not blank the roll */
  }
}

export function useCameraRoll() {
  if (import.meta.client && !loaded) {
    loaded = true
    void refreshCameraRoll()
  }

  return {
    items,
    refresh: refreshCameraRoll,
    async add(item: NewCameraRollItem, limits?: CameraRollLimits): Promise<CameraRollWrite> {
      const outcome = await putCameraRoll(item, limits)
      if (outcome === 'saved') await refreshCameraRoll()
      return outcome
    },
    async remove(id: string): Promise<void> {
      await deleteCameraRoll(id)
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
