// The Genymotion SaaS HTTP API surface a phone needs (https://api.geny.io/cloud).
//
// A phone is a Genymotion RECIPE: a hardware profile plus the phone's own OS
// image, which starts life as a duplicate of the platform's golden image (Android
// with Google Play installed). Powering on starts a disposable instance from that
// recipe; powering off SAVES the instance back into the recipe's image and lets
// the device stop — that save is the persistence: apps, accounts and settings
// survive because the image does. `stop-disposable` is the one call that throws a
// session away, and only teardown uses it.
//
// `fetch` is injectable so the step function is tested against a fake. Errors
// carry the status AND Genymotion's string code so the step function can tell "no
// slot right now" (403 TOO_MANY_RUNNING_VDS — retry) from "this recipe does not
// exist" (terminal).
//
// Facts measured against the live API (2026-11-14 probe, see docs/phones.md):
//   * duplicate-image and create-recipe answer READY at once — no long wait;
//   * `timeouts.{global,inactivity}` are MINUTES (the organisation's own
//     preferences use the same object: {global: 120, inactivity: 30}), 0..28800;
//   * a start past the account's licence answers 403 TOO_MANY_RUNNING_VDS;
//   * GET /v1/recipes/{uuid} is 403 for API tokens — recipes are found through
//     the v3 list (`source=shared` includes the account's own).

const API = 'https://api.geny.io/cloud'
const TIMEOUT_MS = 20_000

export interface GenyInstance {
  uuid: string
  name: string
  state: string
  webrtcUrl: string | null
  adbUrl: string | null
  /** The player's FileUpload plugin endpoint (drag an APK or a file in). */
  fileUploadUrl: string | null
  recipeUuid: string | null
  createdAt: string | null
}

/** The screen a hardware profile renders: the player's aspect comes from here. */
export interface GenyDisplay {
  width: number
  height: number
  density: number
}

export interface GenyImage {
  uuid: string
  name: string
  status: string
}

export interface GenyRecipe {
  uuid: string
  name: string
}

export interface GenymotionClient {
  /** Duplicate `sourceUuid` into a new image named `name` (asynchronous: poll getImage). */
  duplicateImage(sourceUuid: string, name: string): Promise<GenyImage>
  /** null when the image does not exist. */
  getImage(uuid: string): Promise<GenyImage | null>
  /** The account's own image called `name`, if one exists (adopt-before-create). */
  findImageByName(name: string): Promise<GenyImage | null>
  /** Idempotent: a missing image is a success. */
  deleteImage(uuid: string): Promise<void>
  createRecipe(input: { hardwareProfileUuid: string; osImageUuid: string; name: string }): Promise<GenyRecipe>
  findRecipeByName(name: string): Promise<GenyRecipe | null>
  /** Idempotent: a missing recipe is a success. */
  deleteRecipe(uuid: string, opts: { deleteOsImage: boolean }): Promise<void>
  startDisposable(
    recipeUuid: string,
    input: { instanceName: string; timeouts: { global: number; inactivity: number } }
  ): Promise<GenyInstance>
  /** null when the instance does not exist (stopped instances disappear). */
  getInstance(uuid: string): Promise<GenyInstance | null>
  findInstanceByName(name: string): Promise<GenyInstance | null>
  /** Save the device into its recipe's image; the instance stops afterwards.
   *  'gone' when the instance no longer exists (nothing left to save). */
  saveInstance(uuid: string): Promise<'saving' | 'gone'>
  /** Destroy without saving. Idempotent: a missing instance is a success. */
  stopDisposable(uuid: string): Promise<void>
  /** Short-lived token the browser's web player presents for `webrtcUrl`. */
  accessToken(instanceUuid: string): Promise<string>
  /** The first display of a hardware profile, or null when it cannot be read. */
  hardwareDisplay(profileUuid: string): Promise<GenyDisplay | null>
}

export class GenymotionError extends Error {
  status: number
  /** Genymotion's own error code (`TOO_MANY_RUNNING_VDS`, `NOT_FOUND`, …), when sent. */
  code: string | null
  constructor(message: string, status: number, code: string | null = null) {
    super(message)
    this.name = 'GenymotionError'
    this.status = status
    this.code = code
  }
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500 || this.noSlot
  }
  /** The account (or the platform) has no free device slot right now. */
  get noSlot(): boolean {
    return this.code === 'TOO_MANY_RUNNING_VDS' || (this.status === 404 && /slot/i.test(this.message))
  }
}

/** Instance states, as the SaaS API reports them (upper-cased by instanceOf). */
export const GENY_RUNNING_STATES = new Set(['CREATING', 'STARTING', 'BOOTING', 'ONLINE'])
/** On its way out: a save, a stop or a delete is in progress. Still billed. */
export const GENY_ENDING_STATES = new Set(['SAVING', 'SAVED', 'STOPPING', 'DELETING'])
/** Over: nothing runs any more. DELETED is what a finished stop reports. */
export const GENY_GONE_STATES = new Set(['OFFLINE', 'DELETED', 'RECYCLED', 'EXPIRED', 'REVOKED', 'ERROR'])
/** Not usable for a session: ending or gone. */
export const GENY_DEAD_STATES = new Set([...GENY_ENDING_STATES, ...GENY_GONE_STATES])

/** The session is over at the provider: a missing instance or a gone state. */
export function genyInstanceGone(instance: GenyInstance | null): boolean {
  return !instance || GENY_GONE_STATES.has(instance.state)
}

/** Only a READY image can back a recipe or boot a device: an unknown status is
 *  still being written, never "probably fine". */
export function genyImageReady(image: GenyImage): boolean {
  return image.status.toUpperCase() === 'READY'
}

export function genyImageFailed(image: GenyImage): boolean {
  return image.status.toUpperCase() === 'ERROR'
}

type FetchLike = typeof fetch

function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined
}

function instanceOf(raw: unknown): GenyInstance | null {
  const d = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!d || typeof d.uuid !== 'string') return null
  return {
    uuid: d.uuid,
    name: String(d.name ?? ''),
    state: String(d.state ?? '').toUpperCase(),
    webrtcUrl: typeof d.webrtc_url === 'string' && d.webrtc_url ? d.webrtc_url : null,
    adbUrl: typeof d.adb_url === 'string' && d.adb_url ? d.adb_url : null,
    fileUploadUrl: typeof d.file_upload_url === 'string' && d.file_upload_url ? d.file_upload_url : null,
    recipeUuid: typeof d.recipe_uuid === 'string' ? d.recipe_uuid : null,
    createdAt: typeof d.created_at === 'string' ? d.created_at : null
  }
}

function imageOf(raw: unknown): GenyImage | null {
  const d = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!d || typeof d.uuid !== 'string') return null
  return { uuid: d.uuid, name: String(d.name ?? ''), status: String(d.status ?? '').toUpperCase() }
}

/** List responses are paginated `{ count, results }`; tolerate a bare array too. */
function resultsOf(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  const r = (raw as { results?: unknown } | null)?.results
  return Array.isArray(r) ? r : []
}

export function genymotionClient(apiToken: string, fetchImpl: FetchLike = fetch): GenymotionClient {
  async function call(
    path: string,
    init: RequestInit,
    label: string,
    opts: { allow404?: boolean } = {}
  ): Promise<{ status: number; data: unknown }> {
    let res: Response
    try {
      res = await fetchImpl(`${API}${path}`, {
        ...init,
        headers: {
          'x-api-token': apiToken,
          accept: 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(init.headers ?? {})
        },
        signal: timeoutSignal(TIMEOUT_MS)
      })
    } catch (err) {
      throw new GenymotionError(`${label} failed: ${err instanceof Error ? err.message : 'network error'}`, 0)
    }
    const data: unknown = res.status === 204 ? null : await res.json().catch(() => null)
    if (res.ok || (opts.allow404 && res.status === 404)) return { status: res.status, data }
    const body = data as { message?: unknown; detail?: unknown; code?: unknown } | null
    const text = typeof body?.message === 'string' ? body.message : typeof body?.detail === 'string' ? body.detail : ''
    const code = typeof body?.code === 'string' && body.code ? body.code : null
    throw new GenymotionError(
      `${label} failed with HTTP ${res.status}${code ? ` ${code}` : ''}${text ? `: ${text.slice(0, 200)}` : ''}`,
      res.status,
      code
    )
  }

  const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })

  return {
    async duplicateImage(sourceUuid, name) {
      const { data } = await call(`/v1/os-images/${encodeURIComponent(sourceUuid)}/duplicate/`, json({ name }), 'Genymotion image duplicate')
      const image = imageOf(data)
      if (!image) throw new GenymotionError('Genymotion image duplicate returned no uuid', 502)
      return image
    },
    async getImage(uuid) {
      const { status, data } = await call(`/v1/os-images/${encodeURIComponent(uuid)}`, {}, 'Genymotion image', { allow404: true })
      return status === 404 ? null : imageOf(data)
    },
    async findImageByName(name) {
      const { data } = await call(`/v1/os-images/?source=owner&search=${encodeURIComponent(name)}&page_size=30`, {}, 'Genymotion image list')
      return resultsOf(data).map(imageOf).find((i) => i?.name === name) ?? null
    },
    async deleteImage(uuid) {
      await call(`/v1/os-images/${encodeURIComponent(uuid)}`, { method: 'DELETE' }, 'Genymotion image delete', { allow404: true })
    },
    async createRecipe(input) {
      const { data } = await call(
        '/v1/recipes',
        json({ hardware_profile_uuid: input.hardwareProfileUuid, os_image_uuid: input.osImageUuid, name: input.name }),
        'Genymotion recipe create'
      )
      const d = (data as { uuid?: unknown; name?: unknown } | null) ?? {}
      if (typeof d.uuid !== 'string') throw new GenymotionError('Genymotion recipe create returned no uuid', 502)
      return { uuid: d.uuid, name: String(d.name ?? input.name) }
    },
    async findRecipeByName(name) {
      const { data } = await call(`/v3/recipes/?source=shared&search=${encodeURIComponent(name)}&page_size=30`, {}, 'Genymotion recipe list')
      const hit = resultsOf(data).find((r) => (r as { name?: unknown } | null)?.name === name) as { uuid?: unknown } | undefined
      return hit && typeof hit.uuid === 'string' ? { uuid: hit.uuid, name } : null
    },
    async deleteRecipe(uuid, opts) {
      await call(
        `/v1/recipes/${encodeURIComponent(uuid)}`,
        { method: 'DELETE', body: JSON.stringify({ delete_hardware_profile: false, delete_os_image: opts.deleteOsImage }) },
        'Genymotion recipe delete',
        { allow404: true }
      )
    },
    async startDisposable(recipeUuid, input) {
      const { data } = await call(
        `/v1/recipes/${encodeURIComponent(recipeUuid)}/start-disposable`,
        json({ instance_name: input.instanceName, rename_on_conflict: true, timeouts: input.timeouts }),
        'Genymotion start'
      )
      const instance = instanceOf(data)
      if (!instance) throw new GenymotionError('Genymotion start returned no instance', 502)
      return instance
    },
    async getInstance(uuid) {
      const { status, data } = await call(`/v1/instances/${encodeURIComponent(uuid)}`, {}, 'Genymotion instance', { allow404: true })
      return status === 404 ? null : instanceOf(data)
    },
    async findInstanceByName(name) {
      // Newest first, running ones only: a finished session can stay listed, and
      // adopting it would wait on a device that will never come ONLINE.
      // rename_on_conflict may suffix the name, so a prefix match counts.
      for (let page = 1; page <= 3; page++) {
        const { data } = await call(`/v2/instances?page_size=100&ordering=-created_at&page=${page}`, {}, 'Genymotion instance list')
        const rows = resultsOf(data).map(instanceOf).filter((i): i is GenyInstance => !!i)
        const hit = rows.find((i) => (i.name === name || i.name.startsWith(`${name}-`)) && GENY_RUNNING_STATES.has(i.state))
        if (hit) return hit
        if (rows.length < 100) break
      }
      return null
    },
    async saveInstance(uuid) {
      const { status } = await call(`/v1/instances/${encodeURIComponent(uuid)}/save`, json({ action: 'SAVE' }), 'Genymotion save', { allow404: true })
      return status === 404 ? 'gone' : 'saving'
    },
    async stopDisposable(uuid) {
      await call(`/v1/instances/${encodeURIComponent(uuid)}/stop-disposable`, json({}), 'Genymotion stop', { allow404: true })
    },
    async accessToken(instanceUuid) {
      const { data } = await call('/v1/instances/access-token', json({ instance_uuid: instanceUuid }), 'Genymotion access token')
      const token = (data as { access_token?: unknown } | null)?.access_token
      if (typeof token !== 'string' || !token) throw new GenymotionError('Genymotion access token missing', 502)
      return token
    },
    async hardwareDisplay(profileUuid) {
      const { data } = await call(`/v1/hardware-profiles/${encodeURIComponent(profileUuid)}`, {}, 'Genymotion hardware profile', { allow404: true })
      const displays = (data as { display_settings?: { displays?: unknown[] } } | null)?.display_settings?.displays
      const d = (Array.isArray(displays) ? displays[0] : null) as { width?: unknown; height?: unknown; density?: unknown } | null
      const width = Number(d?.width)
      const height = Number(d?.height)
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
      return { width, height, density: Number(d?.density) || 0 }
    }
  }
}
