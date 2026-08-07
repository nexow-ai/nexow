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

export const DASHBOARD_IMAGE_ACCEPT = Object.keys(DASHBOARD_IMAGE_MIME_EXT).join(',')
export const DASHBOARD_VIDEO_ACCEPT = Object.keys(DASHBOARD_VIDEO_MIME_EXT).join(',')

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
  if (isDashboardVideoFile(file)) return dashboardVideoFileExtension(file)
  return dashboardImageFileExtension(file)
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
