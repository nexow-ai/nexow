// What a build that CONTINUES after a failure is told — one wording for every executor (the
// server's slices, the in-browser BYOK loop), appended once to the conversation's last user
// message. The work before the failure is all there — the conversation so far and every file
// written — so the model is told to carry on, never to start over.

import type { WidgetFile } from '~/widgets/files'

/** "index.js (12 lines), lib/a.js (40 lines)" — the tree as the note names it. */
export function noteTree(files: readonly WidgetFile[] | null | undefined): string {
  return files?.length
    ? files.map((f) => `${f.path} (${f.code.split('\n').length} lines)`).join(', ')
    : 'no files changed yet'
}

/**
 * `failed`: the last step failed (an upstream error) and the build retries itself from where
 * it stopped. `retry`: the user pressed Retry on a failed or stopped turn. `detail` is the
 * reason, shortened.
 */
export function continueNote(kind: 'failed' | 'retry', files: readonly WidgetFile[] | null | undefined, detail?: string): string {
  const why = detail ? ` (${detail.replace(/\s+/g, ' ').trim().slice(0, 200)})` : ''
  const lead = kind === 'retry'
    ? `the previous attempt at this request stopped before it finished${why}, and the user pressed Retry`
    : `your last step failed${why} and the build is being retried from where it stopped`
  return `[Build note: ${lead}. Everything done so far is kept: the conversation above and every file written. The files as they stand: ${noteTree(files)}. Check with list_files / read_file what is already done, don't redo finished work, and continue until everything the user asked for exists.]`
}
