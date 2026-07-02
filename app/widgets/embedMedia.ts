export type EmbeddedMediaProvider = 'youtube' | 'vimeo' | 'srg-ssr' | 'direct'

export type EmbeddedMedia =
  | {
      kind: 'iframe'
      provider: Exclude<EmbeddedMediaProvider, 'direct'>
      url: string
      title: string
      allow: string
    }
  | {
      kind: 'video'
      provider: Extract<EmbeddedMediaProvider, 'direct'>
      url: string
      title: string
      contentType?: string
    }

type MediaResolver = (url: URL, title?: string) => EmbeddedMedia | null

const DIRECT_VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  mov: 'video/quicktime',
  m3u8: 'application/vnd.apple.mpegurl'
}

const YOUTUBE_ALLOW = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share'
const EMBED_ALLOW = 'autoplay; encrypted-media; fullscreen; picture-in-picture'
const YOUTUBE_HOSTS = ['youtube.com', 'youtube-nocookie.com']
const SRG_SSR_HOSTS = ['rts.ch', 'srf.ch', 'rsi.ch', 'rtr.ch', 'swissinfo.ch']
const VIMEO_HOSTS = ['vimeo.com']
const YOUTUBE_PATH_PREFIXES = new Set(['embed', 'shorts', 'live'])
const SUPPORTED_MEDIA_ERROR =
  'Unsupported media URL. Try YouTube, RTS/SRF/RSI/RTR Play, Vimeo, or a direct MP4/WebM video URL.'

function parseUrl(rawUrl: string): URL {
  const text = rawUrl.trim()
  if (!text) throw new Error('Add a media URL to embed')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('Media URL is not valid')
  }
  if (url.protocol !== 'https:') throw new Error('Only HTTPS media URLs are supported')
  return url
}

function hostMatches(hostname: string, domains: string[]): boolean {
  const host = hostname.toLowerCase()
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

function youtubeIdFrom(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  if (host === 'youtu.be') return url.pathname.split('/').filter(Boolean)[0] ?? null
  if (!hostMatches(host, YOUTUBE_HOSTS)) return null
  if (url.pathname === '/watch') return url.searchParams.get('v')
  const parts = url.pathname.split('/').filter(Boolean)
  if (YOUTUBE_PATH_PREFIXES.has(parts[0] ?? '')) return parts[1] ?? null
  return null
}

function normalizeYoutubeId(id: string | null): string | null {
  if (!id) return null
  const clean = id.trim()
  return /^[\w-]{6,64}$/.test(clean) ? clean : null
}

function parseStartSeconds(raw: string | null): number | null {
  if (!raw) return null
  if (/^\d+$/.test(raw)) return Number(raw)
  const match = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/)
  if (!match) return null
  const hours = Number(match[1] ?? 0)
  const minutes = Number(match[2] ?? 0)
  const seconds = Number(match[3] ?? 0)
  const total = hours * 3600 + minutes * 60 + seconds
  return total > 0 ? total : null
}

function youtubeEmbed(url: URL, title?: string): EmbeddedMedia | null {
  const id = normalizeYoutubeId(youtubeIdFrom(url))
  if (!id) return null
  const embed = new URL(`https://www.youtube-nocookie.com/embed/${id}`)
  embed.searchParams.set('rel', '0')
  const start = parseStartSeconds(url.searchParams.get('start') ?? url.searchParams.get('t'))
  if (start) embed.searchParams.set('start', String(start))
  return {
    kind: 'iframe',
    provider: 'youtube',
    url: embed.toString(),
    title: title?.trim() || 'YouTube video',
    allow: YOUTUBE_ALLOW
  }
}

function vimeoEmbed(url: URL, title?: string): EmbeddedMedia | null {
  if (!hostMatches(url.hostname, VIMEO_HOSTS)) return null
  const id = url.pathname.split('/').filter(Boolean).find((part) => /^\d{4,}$/.test(part))
  if (!id) return null
  return {
    kind: 'iframe',
    provider: 'vimeo',
    url: `https://player.vimeo.com/video/${id}`,
    title: title?.trim() || 'Vimeo video',
    allow: EMBED_ALLOW
  }
}

function srgSsrEmbed(url: URL, title?: string): EmbeddedMedia | null {
  if (!hostMatches(url.hostname, SRG_SSR_HOSTS)) return null
  const urn = url.searchParams.get('urn')
  if (!urn || !/^urn:(rts|srf|rsi|rtr|swi):(video|audio):[a-zA-Z0-9-]+$/.test(urn)) return null
  const embed = new URL(`${url.origin}/play/embed`)
  embed.searchParams.set('urn', urn)
  return {
    kind: 'iframe',
    provider: 'srg-ssr',
    url: embed.toString(),
    title: title?.trim() || 'SRG SSR media',
    allow: EMBED_ALLOW
  }
}

function directVideo(url: URL, title?: string): EmbeddedMedia | null {
  const ext = url.pathname.split('.').pop()?.toLowerCase() ?? ''
  const contentType = DIRECT_VIDEO_TYPES[ext]
  if (!contentType) return null
  return {
    kind: 'video',
    provider: 'direct',
    url: url.toString(),
    title: title?.trim() || 'Video',
    contentType
  }
}

const MEDIA_RESOLVERS: MediaResolver[] = [
  youtubeEmbed,
  srgSsrEmbed,
  vimeoEmbed,
  directVideo
]

export function resolveMediaEmbed(rawUrl: string, opts: { title?: string } = {}): EmbeddedMedia {
  const url = parseUrl(rawUrl)
  const media = MEDIA_RESOLVERS.reduce<EmbeddedMedia | null>(
    (found, resolve) => found ?? resolve(url, opts.title),
    null
  )
  if (!media) {
    throw new Error(SUPPORTED_MEDIA_ERROR)
  }
  return media
}

export function sameEmbeddedMedia(a: EmbeddedMedia | null, b: EmbeddedMedia | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.kind !== b.kind || a.provider !== b.provider || a.url !== b.url || a.title !== b.title) return false
  if (a.kind === 'iframe' && b.kind === 'iframe') return a.allow === b.allow
  if (a.kind === 'video' && b.kind === 'video') return a.contentType === b.contentType
  return false
}
