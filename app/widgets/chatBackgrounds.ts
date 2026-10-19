// Backgrounds for the widget builder's terminal: a handful of categories and a
// keyless image source (Wikimedia Commons search — freely licensed photos with sized
// thumbnails, CORS-enabled with origin=*). Pure: URL building and response parsing
// only; the picker component fetches and the choice persists per device.

export interface BackgroundCategory {
  id: string
  /** i18n key under widget.chat.cli.backgrounds.categories */
  key: string
  /** Commons search terms (filetype:bitmap is appended). Keep them broad: each must
   *  return a dozen+ landscape images ≥1200px, or the picker opens on "No pictures"
   *  ("video game arcade neon" matched ONE file). */
  query: string
}

export const BACKGROUND_CATEGORIES: readonly BackgroundCategory[] = [
  { id: 'gaming', key: 'gaming', query: 'arcade machines' },
  { id: 'coding', key: 'coding', query: 'programming source code screen' },
  { id: 'cities', key: 'cities', query: 'city skyline night' },
  { id: 'mountains', key: 'mountains', query: 'mountains landscape panorama' },
  { id: 'animals', key: 'animals', query: 'wildlife animal portrait' },
  { id: 'space', key: 'space', query: 'nebula galaxy hubble' },
  { id: 'ocean', key: 'ocean', query: 'ocean waves aerial' },
  { id: 'nature', key: 'nature', query: 'forest sunrise landscape' },
  { id: 'abstract', key: 'abstract', query: 'fractal art' },
  { id: 'retro', key: 'retro', query: 'retro computer terminal' }
]

export const COMMONS_API = 'https://commons.wikimedia.org/w/api.php'
export const BACKGROUND_IMAGE_WIDTH = 1920
export const BACKGROUND_RESULTS = 24
/** The picker grid's thumbnail width — one of Commons' standard steps. */
export const PICKER_THUMB_WIDTH = 330

/** The Commons search request for a category id or a free-text query. */
export function commonsSearchUrl(categoryOrQuery: string, opts: { limit?: number; width?: number; offset?: number } = {}): string {
  const category = BACKGROUND_CATEGORIES.find((c) => c.id === categoryOrQuery)
  const terms = (category?.query ?? categoryOrQuery).trim()
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrsearch: `filetype:bitmap ${terms}`,
    gsrnamespace: '6',
    gsrlimit: String(opts.limit ?? BACKGROUND_RESULTS),
    gsroffset: String(opts.offset ?? 0),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: String(opts.width ?? BACKGROUND_IMAGE_WIDTH),
    iiextmetadatafilter: 'Artist|LicenseShortName'
  })
  return `${COMMONS_API}?${params.toString()}`
}

export interface BackgroundImage {
  id: string
  /** Sized thumbnail (the one to display). */
  url: string
  /** Smaller preview for the picker grid. */
  thumb: string
  title: string
  credit?: string
  license?: string
  width: number
  height: number
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, '').trim()
}

/** Normalise a Commons `query.pages` response; skips non-image, tiny and portrait-heavy files. */
export function parseCommonsImages(json: unknown, opts: { minWidth?: number } = {}): BackgroundImage[] {
  const pages = (json as { query?: { pages?: Record<string, unknown> } } | null)?.query?.pages
  if (!pages || typeof pages !== 'object') return []
  const out: BackgroundImage[] = []
  const minWidth = opts.minWidth ?? 1200
  for (const raw of Object.values(pages)) {
    const page = raw as { pageid?: number; title?: string; index?: number; imageinfo?: Array<Record<string, unknown>> }
    const info = page.imageinfo?.[0]
    if (!info) continue
    const mime = typeof info.mime === 'string' ? info.mime : ''
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) continue
    const width = Number(info.width ?? 0)
    const height = Number(info.height ?? 0)
    const url = typeof info.thumburl === 'string' ? info.thumburl : ''
    if (!url || width < minWidth || height > width * 1.2) continue
    const meta = (info.extmetadata ?? {}) as Record<string, { value?: string }>
    // Commons only renders its standard thumbnail widths (… 330, 500, 960, 1920); any
    // other width (480 was tried) answers HTTP 400 and the picker shows broken images.
    const thumb = url.replace(/\/(\d+)px-/, `/${PICKER_THUMB_WIDTH}px-`)
    out.push({
      id: String(page.pageid ?? url),
      url,
      thumb,
      title: String(page.title ?? '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
      credit: meta.Artist?.value ? stripHtml(meta.Artist.value).slice(0, 80) : undefined,
      license: meta.LicenseShortName?.value ? stripHtml(meta.LicenseShortName.value) : undefined,
      width,
      height,
      ...(typeof page.index === 'number' ? { index: page.index } : {})
    } as BackgroundImage & { index?: number })
  }
  return out
    .sort((a, b) => ((a as { index?: number }).index ?? 0) - ((b as { index?: number }).index ?? 0))
    .map((img) => {
      const { index: _i, ...rest } = img as BackgroundImage & { index?: number }
      return rest
    })
}

export interface ChatBackgroundChoice {
  /** 'none' | a category id | 'custom' */
  mode: 'none' | 'image'
  image?: BackgroundImage
  /** 0..1 — how much the overlay darkens the image (default 0.72). */
  dim?: number
}

export const CHAT_BACKGROUND_KEY = 'nexow-widget-chat-bg'
export const DEFAULT_BACKGROUND_DIM = 0.72

/** Validate a stored choice (localStorage can hold anything). */
export function parseBackgroundChoice(raw: unknown): ChatBackgroundChoice {
  if (!raw || typeof raw !== 'object') return { mode: 'none' }
  const r = raw as Partial<ChatBackgroundChoice>
  if (r.mode !== 'image' || !r.image || typeof r.image.url !== 'string' || !/^https:\/\//.test(r.image.url)) return { mode: 'none' }
  const dim = typeof r.dim === 'number' && r.dim >= 0 && r.dim <= 1 ? r.dim : DEFAULT_BACKGROUND_DIM
  return {
    mode: 'image',
    dim,
    image: {
      id: String(r.image.id ?? r.image.url),
      url: r.image.url,
      thumb: typeof r.image.thumb === 'string' ? r.image.thumb : r.image.url,
      title: String(r.image.title ?? ''),
      credit: typeof r.image.credit === 'string' ? r.image.credit : undefined,
      license: typeof r.image.license === 'string' ? r.image.license : undefined,
      width: Number(r.image.width ?? 0),
      height: Number(r.image.height ?? 0)
    }
  }
}
