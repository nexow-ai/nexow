#!/usr/bin/env node
/**
 * VIDEO POSTERS — give every already-published post video its still.
 *
 *   bun run media:posters                  # dry run: list the videos without a poster
 *   bun run media:posters --yes            # make, upload and record them
 *   bun run media:posters --yes --limit 20
 *
 * New uploads get their poster from the uploader (web composer, profile composer,
 * mobile composer — see app/utils/community/postVideoPoster.ts). This repairs the
 * videos that predate it: for each `profile_post_media` video row whose `poster_url`
 * is null, ffmpeg grabs the frame at 0.1 s (the same instant the clients use), scaled
 * to a 720 px longest edge, as a JPEG; it is uploaded next to the video
 * (`<stem>-poster.jpg`, the owner's folder) and the row's `poster_url` set.
 *
 * Requires migration 20261122120000_post_media_video_poster.sql applied, and ffmpeg on
 * the PATH. Idempotent: rows that already have a poster are skipped, and a re-run
 * overwrites (upsert) a still a crashed run left without its row update. The target
 * project comes from `.env` (NUXT_PUBLIC_SUPABASE_URL, NUXT_SUPABASE_SECRET_KEY);
 * nothing is written without `--yes`.
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { projectRef, service } from '../starter/scripts/lib/supa'
import { POSTER_MAX_EDGE, posterStoragePath } from '../app/utils/community/postVideoPoster'

const run = promisify(execFile)
const args = process.argv.slice(2)
const apply = args.includes('--yes')
const limitArg = args.indexOf('--limit')
const limit = limitArg >= 0 ? Math.max(1, Number(args[limitArg + 1]) || 0) : 500
const BUCKET = 'profile-posts'

interface VideoRow {
  id: string
  url: string
  storage_path: string
}

async function still(url: string, dir: string, id: string): Promise<Buffer | null> {
  const out = join(dir, `${id}.jpg`)
  try {
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', '0.1', '-i', url,
      '-frames:v', '1',
      // Longest edge POSTER_MAX_EDGE, never upscaled, even dimensions.
      '-vf', `scale='if(gt(iw,ih),min(${POSTER_MAX_EDGE},iw),-2)':'if(gt(iw,ih),-2,min(${POSTER_MAX_EDGE},ih))'`,
      '-q:v', '4',
      out
    ], { timeout: 60_000 })
    const bytes = await readFile(out)
    return bytes.length > 0 ? bytes : null
  } catch (error) {
    console.warn(`  ffmpeg failed for ${id}: ${(error as Error).message.split('\n')[0]}`)
    return null
  }
}

async function main(): Promise<void> {
  const admin = service()
  console.log(`${apply ? 'Applying' : 'Dry run'} on project "${projectRef()}"`)

  const { data, error } = await admin
    .from('profile_post_media')
    .select('id, url, storage_path')
    .eq('media_type', 'video')
    .is('poster_url', null)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`Could not read profile_post_media (is 20261122120000 applied?): ${error.message}`)
  const rows = (data ?? []) as VideoRow[]
  console.log(`${rows.length} video(s) without a poster`)
  if (!apply) {
    for (const row of rows) console.log(`  ${row.id}  ${row.storage_path}`)
    console.log('Nothing written. Re-run with --yes to generate them.')
    return
  }

  const dir = await mkdtemp(join(tmpdir(), 'nexow-posters-'))
  let done = 0
  try {
    for (const row of rows) {
      const bytes = await still(row.url, dir, row.id)
      if (!bytes) continue
      const path = posterStoragePath(row.storage_path)
      const { error: upErr } = await admin.storage
        .from(BUCKET)
        .upload(path, bytes, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: true })
      if (upErr) {
        console.warn(`  upload failed for ${row.id}: ${upErr.message}`)
        continue
      }
      const posterUrl = admin.storage.from(BUCKET).getPublicUrl(path).data.publicUrl
      const { error: rowErr } = await admin
        .from('profile_post_media')
        .update({ poster_url: posterUrl })
        .eq('id', row.id)
        .is('poster_url', null)
      if (rowErr) {
        console.warn(`  row update failed for ${row.id}: ${rowErr.message}`)
        continue
      }
      done++
      console.log(`  ✓ ${row.id} (${Math.round(bytes.length / 1024)} KB)`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  console.log(`${done}/${rows.length} poster(s) written`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
