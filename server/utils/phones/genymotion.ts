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
// carry the status so the step function can tell "no slot right now" (retry) from
// "this recipe does not exist" (terminal).

const API = 'https://api.geny.io/cloud'
const TIMEOUT_MS = 20_000

export interface GenyInstance {
  uuid: string
  name: string
  state: string
  webrtcUrl: string | null
  adbUrl: string | null
  recipeUuid: string | null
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
  /** Save the device into its recipe's image; the instance stops afterwards. */
  saveInstance(uuid: string): Promise<void>
  /** Destroy without saving. Idempotent: a missing instance is a success. */
  stopDisposable(uuid: string): Promise<void>
  /** Short-lived token the browser's web player presents for `webrtcUrl`. */
  accessToken(instanceUuid: string): Promise<string>
}

export class GenymotionError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'GenymotionError'
    this.status = status
  }
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500
  }
}

/** Instance states, as the SaaS API reports them. */
export const GENY_RUNNING_STATES = new Set(['CREATING', 'STARTING', 'BOOTING', 'ONLINE'])
export const GENY_ENDING_STATES = new Set(['SAVING', 'SAVED', 'STOPPING'])
/** The instance is gone or as good as: its session is over. */
export const GENY_DEAD_STATES = new Set(['OFFLINE', 'RECYCLED', 'EXPIRED', 'REVOKED', 'ERROR', 'DELETING'])

/** An image still being written cannot back a recipe yet. */
export function genyImageReady(image: GenyImage): boolean {
  return !['CREATING', 'DUPLICATING', 'PENDING', 'SAVING', 'DELETING'].includes(image.status.toUpperCase())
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
    recipeUuid: typeof d.recipe_uuid === 'string' ? d.recipe_uuid : null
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
    const message = (data as { message?: unknown; detail?: unknown } | null)
    const text =
      typeof message?.message === 'string' ? message.message : typeof message?.detail === 'string' ? message.detail : ''
    throw new GenymotionError(`${label} failed with HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`, res.status)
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
      const { data } = await call('/v2/instances?page_size=100', {}, 'Genymotion instance list')
      return resultsOf(data).map(instanceOf).find((i) => i?.name === name) ?? null
    },
    async saveInstance(uuid) {
      await call(`/v1/instances/${encodeURIComponent(uuid)}/save`, json({ action: 'SAVE' }), 'Genymotion save')
    },
    async stopDisposable(uuid) {
      await call(`/v1/instances/${encodeURIComponent(uuid)}/stop-disposable`, json({}), 'Genymotion stop', { allow404: true })
    },
    async accessToken(instanceUuid) {
      const { data } = await call('/v1/instances/access-token', json({ instance_uuid: instanceUuid }), 'Genymotion access token')
      const token = (data as { access_token?: unknown } | null)?.access_token
      if (typeof token !== 'string' || !token) throw new GenymotionError('Genymotion access token missing', 502)
      return token
    }
  }
}
