import { firstPartyHostnames } from './pwa/origin'
import { assetFiles, findAsset } from './assets'
import type { WidgetFile } from './files'

export type EmbeddedMediaProvider =
  | 'youtube'
  | 'vimeo'
  | 'srg-ssr'
  | 'tiktok'
  | 'instagram'
  | 'x'
  | 'linkedin'
  | 'spotify'
  | 'soundcloud'
  | 'direct'
  | 'web'
  | 'device'

export type WebEmbedBlockReason = 'frame-ancestors' | 'x-frame-options' | 'fetch-error'

export interface WebEmbedBlock {
  reason: WebEmbedBlockReason
  message: string
  header?: string
  headerValue?: string
}

export type EmbeddedMedia =
  | {
      kind: 'camera'
      provider: Extract<EmbeddedMediaProvider, 'device'>
      url: 'device:camera'
      title: string
      facingMode?: 'user' | 'environment'
    }
  | {
      // A cloud PC (Insert PC). Rendered by the host over the sandbox like camera,
      // but the desktop is reached through PcEmbed.vue (noVNC / provider console),
      // keyed only by the VM id — no provider/url the sandbox could forge.
      kind: 'pc'
      provider: Extract<EmbeddedMediaProvider, 'device'>
      url: 'device:pc'
      title: string
      vmId: string
    }
  | {
      kind: 'iframe'
      provider: Exclude<EmbeddedMediaProvider, 'direct' | 'device'>
      url: string
      title: string
      allow: string
      sandbox?: string
      referrerPolicy?: ReferrerPolicy
      blocked?: WebEmbedBlock
    }
  | {
      kind: 'video'
      provider: Extract<EmbeddedMediaProvider, 'direct'>
      url: string
      title: string
      contentType?: string
    }
  | {
      /** A cloud Android phone (app/components/phones/PhoneEmbed.vue). The id names
       *  a `phones` row; the server refuses a session for one the caller does not own. */
      kind: 'phone'
      provider: Extract<EmbeddedMediaProvider, 'device'>
      url: 'device:phone'
      title: string
      phoneId: string
    }
  | {
      /** One of the widget's OWN uploaded files (~/widgets/assets): an image, video, MP3,
       *  PDF, Word or Excel document, drawn by app/components/files/FileEmbed.vue. Keyed
       *  by its path in the widget's tree only — the overlay reads the pointer from the
       *  widget's CURRENT files, so the sandbox can't name bytes the widget doesn't hold,
       *  and a saved edit swaps the bytes without a remount. */
      kind: 'file'
      provider: Extract<EmbeddedMediaProvider, 'device'>
      url: string
      title: string
      /** The file's display path (`assets/report.pdf`). */
      path: string
    }

type MediaResolver = (url: URL, title?: string) => EmbeddedMedia | null

const PHONE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The embed `ctx.embed.file(path)` asks for, checked against the widget's tree. Throws a
 *  message the widget shows when the path names no file it holds. */
export function resolveFileEmbed(params: unknown, files: readonly WidgetFile[]): EmbeddedMedia {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
  const raw = typeof p.path === 'string' ? p.path.trim().replace(/^\.?\//, '') : ''
  if (!raw) throw new Error('ctx.embed.file needs the path of one of this widget\'s files, like "assets/report.pdf".')
  const asset = findAsset(files, raw)
  if (!asset) {
    const have = assetFiles(files).map((a) => a.displayPath)
    throw new Error(`This widget has no file at "${raw}".${have.length ? ` It has: ${have.join(', ')}.` : ' Add one from the Code tab or the chat "+" menu.'}`)
  }
  const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim() : asset.pointer.name
  return { kind: 'file', provider: 'device', url: `asset:${asset.displayPath}`, title, path: asset.displayPath }
}

/** The embed a Phone widget's starter code asks for. Validates the id shape only;
 *  ownership is the server's call at /api/phones/:id/session. */
export function resolvePhoneEmbed(opts: { id?: unknown; title?: unknown } = {}): EmbeddedMedia {
  const id = typeof opts.id === 'string' ? opts.id.trim().toLowerCase() : ''
  if (!PHONE_ID_RE.test(id)) throw new Error('Phone id is required')
  const title = typeof opts.title === 'string' && opts.title.trim() ? opts.title.trim() : 'Phone'
  return { kind: 'phone', provider: 'device', url: 'device:phone', title, phoneId: id }
}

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
const WEB_ALLOW = 'fullscreen; picture-in-picture'
const WEB_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox'
const YOUTUBE_HOSTS = ['youtube.com', 'youtube-nocookie.com']
const SRG_SSR_VENDOR_BY_DOMAIN = {
  'rts.ch': 'rts',
  'srf.ch': 'srf',
  'rsi.ch': 'rsi',
  'rtr.ch': 'rtr',
  'swissinfo.ch': 'swi'
} as const
const VIMEO_HOSTS = ['vimeo.com']
const YOUTUBE_PATH_PREFIXES = new Set(['embed', 'shorts', 'live'])
// `live_stream` sits where a video id normally would (/embed/live_stream?channel=…)
// but is a keyword, not an id — see youtubeChannelFrom.
const YOUTUBE_LIVE_STREAM_PATH = 'live_stream'
const YOUTUBE_CHANNEL_ID_RE = /^UC[\w-]{20,30}$/
const SRG_SSR_URN_RE = /^urn:(rts|srf|rsi|rtr|swi):(video|audio):[a-zA-Z0-9-]+$/
const SUPPORTED_MEDIA_ERROR =
  'This URL is not an embeddable media source. Use an embeddable media link or a direct HTTPS video file.'

type SrgSsrVendor = (typeof SRG_SSR_VENDOR_BY_DOMAIN)[keyof typeof SRG_SSR_VENDOR_BY_DOMAIN]

function parseUrl(rawUrl: string, label = 'media URL'): URL {
  const text = rawUrl.trim()
  const displayLabel = `${label[0]?.toUpperCase() ?? ''}${label.slice(1)}`
  if (!text) throw new Error(`Add a ${label} to embed`)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`${displayLabel} is not valid`)
  }
  if (url.protocol !== 'https:') throw new Error(`Only HTTPS ${label}s are supported`)
  return url
}

function hostMatches(hostname: string, domains: string[]): boolean {
  const host = hostname.toLowerCase()
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

/**
 * Refuse a web embed that points back at THIS app's own origin.
 *
 * WEB_SANDBOX carries `allow-same-origin` alongside `allow-scripts`, and the web
 * embed renders in the HOST document (MediaEmbed.vue, a sibling of the widget's
 * sandbox iframe — not inside it). For a third-party page that pairing is both
 * correct and required: a real site needs its own origin to function at all, and
 * being cross-origin is what keeps it away from us.
 *
 * Point it at our own origin and the pairing inverts. `allow-same-origin` on a
 * same-origin document means the frame is not sandboxed away from us at all: it
 * reaches `window.parent`, reads localStorage and IndexedDB (the sealed BYOK key,
 * connection credentials, every synced doc and chat thread) and issues
 * cookie-authenticated `fetch('/api/...')` calls as the signed-in user.
 *
 * That is a privilege escalation rather than a footgun because the URL is not
 * always the account holder's own: `ctx.embed.web()` is callable from widget
 * code, and widget code arrives from the marketplace, from the model, or from a
 * collaborator on a shared live screen. None of those may climb out of
 * `sandbox="allow-scripts"` into the host account, so the check lives here — in
 * the one function that mints a WEB_SANDBOX frame — rather than at any single
 * caller.
 */
function isAppOrigin(url: URL): boolean {
  if (typeof window === 'undefined' || !window.location?.origin) return false
  try {
    if (url.origin === new URL(window.location.origin).origin) return true
    // The sibling host of this deployment (~/widgets/pwa/origin) is ours as well: its
    // session and app shell are exactly what this check keeps out of reach.
    return firstPartyHostnames(window.location.hostname).includes(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

function srgSsrVendorFrom(hostname: string): SrgSsrVendor | null {
  const host = hostname.toLowerCase()
  for (const [domain, vendor] of Object.entries(SRG_SSR_VENDOR_BY_DOMAIN)) {
    if (host === domain || host.endsWith(`.${domain}`)) return vendor
  }
  return null
}

function youtubeIdFrom(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  if (host === 'youtu.be') return url.pathname.split('/').filter(Boolean)[0] ?? null
  if (!hostMatches(host, YOUTUBE_HOSTS)) return null
  if (url.pathname === '/watch') return url.searchParams.get('v')
  const parts = url.pathname.split('/').filter(Boolean)
  if (!YOUTUBE_PATH_PREFIXES.has(parts[0] ?? '')) return null
  const id = parts[1] ?? null
  return id === YOUTUBE_LIVE_STREAM_PATH ? null : id
}

/**
 * The channel id behind a "whatever this channel is streaming right now" URL.
 *
 * YouTube serves that at /embed/live_stream?channel=<UC…>, and it is the only
 * YouTube URL for a live broadcast that does not go stale: a video id points at
 * ONE broadcast, and once that broadcast ends the player answers "this live
 * stream recording is not available" forever (every well-known NASA/ISS live id
 * is in exactly that state). Accepts the embed form and the channel permalink
 * (/channel/<UC…>/live) that a browser address bar shows.
 */
function youtubeChannelFrom(url: URL): string | null {
  if (!hostMatches(url.hostname, YOUTUBE_HOSTS)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  const channel = parts[0] === 'channel' && parts[2] === 'live'
    ? parts[1]
    : parts.at(-1) === YOUTUBE_LIVE_STREAM_PATH
      ? url.searchParams.get('channel')?.trim()
      : null
  return channel && YOUTUBE_CHANNEL_ID_RE.test(channel) ? channel : null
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
  const channel = youtubeChannelFrom(url)
  const id = channel ? null : normalizeYoutubeId(youtubeIdFrom(url))
  if (!channel && !id) return null
  const embed = new URL(`https://www.youtube-nocookie.com/embed/${channel ? YOUTUBE_LIVE_STREAM_PATH : id}`)
  if (channel) embed.searchParams.set('channel', channel)
  embed.searchParams.set('rel', '0')
  const start = parseStartSeconds(url.searchParams.get('start') ?? url.searchParams.get('t'))
  if (start) embed.searchParams.set('start', String(start))
  return {
    kind: 'iframe',
    provider: 'youtube',
    url: embed.toString(),
    title: title?.trim() || (channel ? 'YouTube live stream' : 'YouTube video'),
    allow: YOUTUBE_ALLOW
  }
}

/**
 * The public YouTube page behind one of our embed URLs — the escape hatch we
 * offer when the player refuses to play a video in place. Returns null for
 * anything that is not a YouTube embed.
 */
export function youtubeWatchUrl(embedUrl: string): string | null {
  let url: URL
  try {
    url = new URL(embedUrl)
  } catch {
    return null
  }
  if (!hostMatches(url.hostname, YOUTUBE_HOSTS)) return null
  const [prefix, id] = url.pathname.split('/').filter(Boolean)
  if (prefix !== 'embed' || !id) return null
  if (id !== YOUTUBE_LIVE_STREAM_PATH) return `https://www.youtube.com/watch?v=${id}`
  const channel = url.searchParams.get('channel')
  return channel ? `https://www.youtube.com/channel/${channel}/live` : null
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

function srgSsrUrnFrom(url: URL, vendor: SrgSsrVendor): string | null {
  const urn = url.searchParams.get('urn')?.trim()
  if (urn && SRG_SSR_URN_RE.test(urn)) return urn

  const tvLiveId = url.searchParams.get('tvLiveId')?.trim()
  if (tvLiveId && /^\d+$/.test(tvLiveId)) return `urn:${vendor}:video:${tvLiveId}`

  const radioLiveId = url.searchParams.get('radioLiveId')?.trim()
  if (radioLiveId && /^\d+$/.test(radioLiveId)) return `urn:${vendor}:audio:${radioLiveId}`

  return null
}

function srgSsrEmbed(url: URL, title?: string): EmbeddedMedia | null {
  const vendor = srgSsrVendorFrom(url.hostname)
  if (!vendor) return null
  const urn = srgSsrUrnFrom(url, vendor)
  if (!urn) return null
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

// --- social embeds -----------------------------------------------------------
//
// Added for saved board links: the point of saving a reel is watching it later
// without leaving. Each of these builds the provider's OWN player URL from an id
// we parse out ourselves. We never render provider-supplied HTML (oEmbed's
// `html` field is a blockquote plus a <script> — running that would hand a
// third party script execution on our origin), and we never re-host the media.

const TIKTOK_HOSTS = ['tiktok.com']
const INSTAGRAM_HOSTS = ['instagram.com', 'instagr.am']
const X_HOSTS = ['x.com', 'twitter.com']
const LINKEDIN_HOSTS = ['linkedin.com']
const SPOTIFY_HOSTS = ['spotify.com']
const SOUNDCLOUD_HOSTS = ['soundcloud.com']
const INSTAGRAM_KINDS = new Set(['p', 'reel', 'reels', 'tv'])
const SPOTIFY_KINDS = new Set(['track', 'album', 'playlist', 'episode', 'show', 'artist'])

function tiktokEmbed(url: URL, title?: string): EmbeddedMedia | null {
  if (!hostMatches(url.hostname, TIKTOK_HOSTS)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  // /@user/video/123…, /v/123….html, /embed/v2/123…
  const id = parts.find((part) => /^\d{6,32}$/.test(part))
    ?? parts.find((part) => /^\d{6,32}\.html$/.test(part))?.replace('.html', '')
  // A short link (vm.tiktok.com/ZM…) carries no id at all — the caller has to
  // resolve it first (resolveLinkPreview stores that as meta.canonicalUrl).
  if (!id) return null
  return {
    kind: 'iframe',
    provider: 'tiktok',
    url: `https://www.tiktok.com/embed/v2/${id}`,
    title: title?.trim() || 'TikTok video',
    allow: EMBED_ALLOW
  }
}

function instagramEmbed(url: URL, title?: string): EmbeddedMedia | null {
  if (!hostMatches(url.hostname, INSTAGRAM_HOSTS)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  const kindIndex = parts.findIndex((part) => INSTAGRAM_KINDS.has(part))
  const kind = kindIndex >= 0 ? parts[kindIndex] : null
  const code = kindIndex >= 0 ? parts[kindIndex + 1] : null
  if (!kind || !code || !/^[A-Za-z0-9_-]{5,32}$/.test(code)) return null
  // Instagram serves /reel/<code>/embed and /p/<code>/embed. Public posts render;
  // some Reels show a poster and push to the app — their call, not ours.
  const path = kind === 'p' ? 'p' : 'reel'
  return {
    kind: 'iframe',
    provider: 'instagram',
    url: `https://www.instagram.com/${path}/${code}/embed/`,
    title: title?.trim() || 'Instagram post',
    allow: EMBED_ALLOW
  }
}

function xEmbed(url: URL, title?: string): EmbeddedMedia | null {
  if (!hostMatches(url.hostname, X_HOSTS)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  const statusIndex = parts.indexOf('status')
  const id = statusIndex >= 0 ? parts[statusIndex + 1] : null
  if (!id || !/^\d{6,32}$/.test(id)) return null
  const embed = new URL('https://platform.twitter.com/embed/Tweet.html')
  embed.searchParams.set('id', id)
  return {
    kind: 'iframe',
    provider: 'x',
    url: embed.toString(),
    title: title?.trim() || 'Post on X',
    allow: EMBED_ALLOW
  }
}

/** LinkedIn publishes posts under two shapes — the shared permalink
 *  (/posts/<slug>-activity-<id>-<hash>) and the in-feed one
 *  (/feed/update/urn:li:activity:<id>) — and its own "Embed this post" button
 *  hands out /embed/feed/update/urn:li:<type>:<id>. Pull the urn out of either
 *  and rebuild that, so a shared LinkedIn post plays where it was shared. */
function linkedinEmbed(url: URL, title?: string): EmbeddedMedia | null {
  if (!hostMatches(url.hostname, LINKEDIN_HOSTS)) return null
  const path = decodeURIComponent(url.pathname)
  const urn = /urn:li:(activity|share|ugcPost):(\d{6,32})/i.exec(path)
  const type = urn?.[1] ?? 'activity'
  const id = urn?.[2] ?? /-activity-(\d{6,32})/i.exec(path)?.[1]
  if (!id) return null
  return {
    kind: 'iframe',
    provider: 'linkedin',
    url: `https://www.linkedin.com/embed/feed/update/urn:li:${type}:${id}`,
    title: title?.trim() || 'LinkedIn post',
    allow: EMBED_ALLOW
  }
}

function spotifyEmbed(url: URL, title?: string): EmbeddedMedia | null {
  if (!hostMatches(url.hostname, SPOTIFY_HOSTS)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  const kindIndex = parts.findIndex((part) => SPOTIFY_KINDS.has(part))
  const kind = kindIndex >= 0 ? parts[kindIndex] : null
  const id = kindIndex >= 0 ? parts[kindIndex + 1] : null
  if (!kind || !id || !/^[A-Za-z0-9]{10,40}$/.test(id)) return null
  return {
    kind: 'iframe',
    provider: 'spotify',
    url: `https://open.spotify.com/embed/${kind}/${id}`,
    title: title?.trim() || 'Spotify',
    allow: EMBED_ALLOW
  }
}

function soundcloudEmbed(url: URL, title?: string): EmbeddedMedia | null {
  if (!hostMatches(url.hostname, SOUNDCLOUD_HOSTS)) return null
  // SoundCloud's player takes the track URL itself rather than an id.
  if (url.pathname.split('/').filter(Boolean).length < 2) return null
  const embed = new URL('https://w.soundcloud.com/player/')
  embed.searchParams.set('url', url.toString())
  return {
    kind: 'iframe',
    provider: 'soundcloud',
    url: embed.toString(),
    title: title?.trim() || 'SoundCloud',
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

type IframeEmbeddedMedia = Extract<EmbeddedMedia, { kind: 'iframe' }>

function webPage(url: URL, title?: string): IframeEmbeddedMedia {
  return {
    kind: 'iframe',
    provider: 'web',
    url: url.toString(),
    title: title?.trim() || url.hostname,
    allow: WEB_ALLOW,
    sandbox: WEB_SANDBOX,
    referrerPolicy: 'strict-origin-when-cross-origin'
  }
}

const MEDIA_RESOLVERS: MediaResolver[] = [
  youtubeEmbed,
  srgSsrEmbed,
  vimeoEmbed,
  tiktokEmbed,
  instagramEmbed,
  xEmbed,
  linkedinEmbed,
  spotifyEmbed,
  soundcloudEmbed,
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

/**
 * Non-throwing resolveMediaEmbed, for surfaces that ASK whether something is
 * playable rather than demand it — a board tile decides between a player and a
 * link card, and "not playable" is an ordinary answer there, not an error.
 *
 * Pass `fallbackUrl` (the stored canonicalUrl) for short links: vm.tiktok.com
 * carries no video id, only the URL it redirects to does.
 */
export function tryResolveMediaEmbed(
  rawUrl: string | null | undefined,
  opts: { title?: string, fallbackUrl?: string | null } = {}
): EmbeddedMedia | null {
  for (const candidate of [rawUrl, opts.fallbackUrl]) {
    if (!candidate) continue
    try {
      return resolveMediaEmbed(candidate, { ...(opts.title ? { title: opts.title } : {}) })
    } catch {
      // Not embeddable through this URL — try the next candidate.
    }
  }
  return null
}

export function resolveWebEmbed(rawUrl: string, opts: { title?: string } = {}): IframeEmbeddedMedia {
  const url = parseUrl(rawUrl, 'web page URL')
  // See isAppOrigin: a WEB_SANDBOX frame on our own origin is not a sandbox.
  // Re-run this on any server-resolved final URL too — a redirect must not be
  // able to land where the original URL was refused.
  if (isAppOrigin(url)) {
    throw new Error('Nexow itself cannot be embedded as a web page')
  }
  return webPage(url, opts.title)
}

export function resolveCameraEmbed(opts: { title?: string; facingMode?: 'user' | 'environment' } = {}): EmbeddedMedia {
  return {
    kind: 'camera',
    provider: 'device',
    url: 'device:camera',
    title: opts.title?.trim() || 'Camera',
    facingMode: opts.facingMode
  }
}

/** The host-rendered PC embed (ctx.embed.pc). vmId ties it to a virtual_machines row;
 *  PcEmbed.vue resolves the live console from it. */
export function resolvePcEmbed(opts: { vmId: string; title?: string }): EmbeddedMedia {
  return {
    kind: 'pc',
    provider: 'device',
    url: 'device:pc',
    title: opts.title?.trim() || 'PC',
    vmId: opts.vmId
  }
}

function sameWebEmbedBlock(a: WebEmbedBlock | undefined, b: WebEmbedBlock | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.reason === b.reason && a.message === b.message && a.header === b.header && a.headerValue === b.headerValue
}

export function sameEmbeddedMedia(a: EmbeddedMedia | null, b: EmbeddedMedia | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.kind !== b.kind || a.provider !== b.provider || a.url !== b.url || a.title !== b.title) return false
  if (a.kind === 'iframe' && b.kind === 'iframe') {
    return (
      a.allow === b.allow &&
      a.sandbox === b.sandbox &&
      a.referrerPolicy === b.referrerPolicy &&
      sameWebEmbedBlock(a.blocked, b.blocked)
    )
  }
  if (a.kind === 'video' && b.kind === 'video') return a.contentType === b.contentType
  if (a.kind === 'camera' && b.kind === 'camera') return a.facingMode === b.facingMode
  if (a.kind === 'pc' && b.kind === 'pc') return a.vmId === b.vmId
  if (a.kind === 'phone' && b.kind === 'phone') return a.phoneId === b.phoneId
  if (a.kind === 'file' && b.kind === 'file') return a.path === b.path
  return false
}
