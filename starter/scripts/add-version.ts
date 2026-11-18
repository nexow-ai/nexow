#!/usr/bin/env node
/**
 * ADD-VERSION — append a hand-written version to an existing starter widget.
 *
 *   bun starter/scripts/add-version.ts <slug> <code-file> "<prompt>" "<assistant note>"
 *
 * Adds vN.js, the version + history entries, the chat turns and the new codeHash.
 * Publishing stays `starter:seed` (the changed hash publishes as the next version).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { hashWidgetCode } from '../../app/widgets/db/codeHash'
import { readWidget, versionFileName, writeWidget } from './lib/pack'

const [slug, codeFile, prompt, note] = process.argv.slice(2)
if (!slug || !codeFile || !prompt || !note) throw new Error('usage: add-version <slug> <code-file> <prompt> <note>')

const w = readWidget(slug)
const code = readFileSync(resolve(codeFile), 'utf8')
const codeHash = hashWidgetCode(code)
if (codeHash === w.template.codeHash) throw new Error('code unchanged')
const id = `v${w.template.versions.length + 1}`
const at = Date.now()
const provenance = { origin: 'manual', authorUsername: 'nexow', codeHash }

w.template.versions.push({ id, file: versionFileName(w.template.versions.length), createdAt: at, prompt, provenance })
w.template.history = [...(w.template.history ?? []), { createdAt: at, origin: 'manual', codeHash, authorUsername: 'nexow', n: w.template.history?.length ?? 0 }]
w.template.activeVersionId = id
w.template.codeHash = codeHash
w.code.set(id, code)
w.chat.push(
  { role: 'user', content: prompt, at, authorUsername: 'nexow' },
  { role: 'assistant', content: note, at: at + 1000, versionId: id }
)
writeWidget(w)
console.log(`${slug}: added ${id} (${codeHash})`)
