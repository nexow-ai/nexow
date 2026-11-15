import { ENTRY_PATH, isFrontendPath, isValidPath, MAX_FILES, MAX_TREE_CHARS, validateFiles, versionFiles, type WidgetFile } from '~/widgets/files'
import type { DataSource } from './contracts'
import { linkWidgetFiles } from '~/widgets/moduleGraph'

/** A private data share ships only files that may run in the client sandbox. */
export function isDataSourcePath(path: string) {
  return isValidPath(path) && isFrontendPath(path) && path.toLowerCase() !== 'app.json' && !path.split('/').some(segment => /^\./.test(segment) || /^(backend|server|private|secrets?|credentials)(?:\.|$)/i.test(segment))
}
export function dataSourceOf(version: DataSource): DataSource {
  const files = versionFiles(version).filter(file => isDataSourcePath(file.path))
  if (validateFiles(files)) throw new Error('invalid_source')
  const linked = linkWidgetFiles(files)
  if (!linked.ok) throw new Error('unshareable_dependencies: ' + linked.error)
  return { code: files.find(file => file.path === ENTRY_PATH)!.code, files }
}
/** Validate before canonicalizing: do not quietly keep server files supplied by
 * an older or tampered client, or extra keys containing private configuration. */
export function validateDataSource(input: unknown): DataSource {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_source')
  const source = input as Record<string, unknown>
  if (new TextEncoder().encode(JSON.stringify(source)).byteLength > 500_000) throw new Error('invalid_source')
  if (Object.keys(source).some(key => key !== 'code' && key !== 'files') || typeof source.code !== 'string' || !source.code || source.code.length > MAX_TREE_CHARS) throw new Error('invalid_source')
  if (source.files === undefined) {
    if (!linkWidgetFiles([{ path: ENTRY_PATH, code: source.code }]).ok) throw new Error('invalid_source')
    return { code: source.code }
  }
  if (!Array.isArray(source.files) || !source.files.length || source.files.length > MAX_FILES) throw new Error('invalid_source')
  const files: WidgetFile[] = source.files.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('invalid_source')
    const file = entry as Record<string, unknown>
    if (Object.keys(file).some(key => key !== 'path' && key !== 'code') || typeof file.path !== 'string' || typeof file.code !== 'string' || !isDataSourcePath(file.path)) throw new Error('invalid_source')
    return { path: file.path, code: file.code }
  })
  if (new Set(files.map(file => file.path)).size !== files.length || validateFiles(files) || files.find(file => file.path === ENTRY_PATH)?.code !== source.code || !linkWidgetFiles(files).ok) throw new Error('invalid_source')
  return { code: source.code, files }
}
