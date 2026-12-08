import { assetExtensions } from '~/widgets/assets'

type FileLike = Pick<File, 'name' | 'type'>
type ClipboardFileItem = Pick<DataTransferItem, 'kind' | 'type' | 'getAsFile'>
type ListLike<T> = ArrayLike<T> | Iterable<T>
const handledDashboardPasteEvents = new WeakSet<ClipboardEvent>()

export const DASHBOARD_IMAGE_MIME_EXT: Record<string, string> = {
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/webp': 'webp'
}

export const DASHBOARD_VIDEO_MIME_EXT: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/ogg': 'ogv'
}

const DASHBOARD_IMAGE_EXTS = new Set([...Object.values(DASHBOARD_IMAGE_MIME_EXT), 'jpeg'])
const DASHBOARD_VIDEO_EXTS = new Set([...Object.values(DASHBOARD_VIDEO_MIME_EXT), 'mov', 'm4v'])
const DASHBOARD_AUDIO_EXTS = new Set(assetExtensions(['audio']))
const DASHBOARD_WORD_EXTS = new Set(['doc', 'docx'])
const DASHBOARD_EXCEL_EXTS = new Set(['xls', 'xlsx'])

const DASHBOARD_WORD_MIME = new Set([
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
])
const DASHBOARD_EXCEL_MIME = new Set([
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
])

/** What the empty-widget "Add media" tile can turn into a widget. */
export type DashboardMediaKind = 'image' | 'video' | 'audio' | 'pdf' | 'word' | 'excel'

export const DASHBOARD_IMAGE_ACCEPT = Object.keys(DASHBOARD_IMAGE_MIME_EXT).join(',')
export const DASHBOARD_VIDEO_ACCEPT = Object.keys(DASHBOARD_VIDEO_MIME_EXT).join(',')
/** File-picker filter for audio: every audio format a widget holds (~/widgets/assets). */
export const DASHBOARD_AUDIO_ACCEPT = [...DASHBOARD_AUDIO_EXTS].map((e) => `.${e}`).join(',')
/** File-picker filter for the empty-widget media tile: image, video, PDF, Word, Excel, audio. */
export const DASHBOARD_MEDIA_ACCEPT = [
  DASHBOARD_IMAGE_ACCEPT,
  DASHBOARD_VIDEO_ACCEPT,
  DASHBOARD_AUDIO_ACCEPT,
  'audio/mpeg',
  'application/pdf',
  '.pdf',
  '.doc',
  '.docx',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls',
  '.xlsx',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
].join(',')

function listToArray<T>(value: ListLike<T> | null | undefined): T[] {
  return value ? Array.from(value) : []
}

function nameExtension(file: FileLike): string | null {
  const dot = file.name.lastIndexOf('.')
  if (dot < 0 || dot === file.name.length - 1) return null
  const ext = file.name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '')
  return ext && ext.length <= 12 ? ext : null
}

export function dashboardImageFileExtension(file: FileLike): string {
  const fromType = DASHBOARD_IMAGE_MIME_EXT[file.type]
  if (fromType) return fromType
  const fromName = nameExtension(file)
  if (fromName) return fromName
  return 'png'
}

export function dashboardVideoFileExtension(file: FileLike): string {
  const fromType = DASHBOARD_VIDEO_MIME_EXT[file.type]
  if (fromType) return fromType
  const fromName = nameExtension(file)
  if (fromName) return fromName
  return 'mp4'
}

export function dashboardMediaFileExtension(file: FileLike): string {
  const kind = dashboardMediaKind(file)
  if (kind === 'video') return dashboardVideoFileExtension(file)
  if (kind === 'image') return dashboardImageFileExtension(file)
  const fromName = nameExtension(file)
  if (fromName) return fromName
  if (kind === 'audio') return 'mp3'
  if (kind === 'pdf') return 'pdf'
  if (kind === 'word') return 'docx'
  if (kind === 'excel') return 'xlsx'
  return 'bin'
}

/** Image, video, audio, PDF, Word, or Excel — or null when this tile should refuse the file. */
export function dashboardMediaKind(file: FileLike): DashboardMediaKind | null {
  if (isDashboardImageFile(file)) return 'image'
  if (isDashboardVideoFile(file)) return 'video'
  const ext = nameExtension(file)
  const type = (file.type || '').toLowerCase()
  if (type === 'audio/mpeg' || type === 'audio/mp3' || (!!ext && DASHBOARD_AUDIO_EXTS.has(ext))) return 'audio'
  if (type === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (DASHBOARD_WORD_MIME.has(type) || (!!ext && DASHBOARD_WORD_EXTS.has(ext))) return 'word'
  if (DASHBOARD_EXCEL_MIME.has(type) || (!!ext && DASHBOARD_EXCEL_EXTS.has(ext))) return 'excel'
  return null
}

export function isDashboardImageFile(file: FileLike): boolean {
  if (file.type.startsWith('image/')) return true
  const fromName = nameExtension(file)
  return !!fromName && DASHBOARD_IMAGE_EXTS.has(fromName)
}

export function isDashboardVideoFile(file: FileLike): boolean {
  if (file.type.startsWith('video/')) return true
  const fromName = nameExtension(file)
  return !!fromName && DASHBOARD_VIDEO_EXTS.has(fromName)
}

export function clipboardImageFiles(data: { files?: ListLike<File> | null; items?: ListLike<ClipboardFileItem> | null } | null | undefined): File[] {
  if (!data) return []

  const files = listToArray(data.files).filter(isDashboardImageFile)
  if (files.length) return files

  return listToArray(data.items)
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => !!file && isDashboardImageFile(file))
}

export function isEditablePasteTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined') return false
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest([
    'input',
    'textarea',
    'select',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[role="textbox"]',
    '.cm-editor',
    '.cm-content'
  ].join(','))
}

export function claimDashboardImagePasteEvent(e: ClipboardEvent): boolean {
  if (e.defaultPrevented || handledDashboardPasteEvents.has(e)) return false
  handledDashboardPasteEvents.add(e)
  e.preventDefault()
  e.stopImmediatePropagation()
  return true
}
