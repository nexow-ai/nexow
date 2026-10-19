// A small line diff for the transcript's edit_file rows: the snippet the model replaced
// against the snippet it wrote, as +/− lines. Pure, dependency-free; an LCS over lines
// (the snippets are small by construction — the tool refuses whole-file rewrites).

export type DiffLineKind = 'same' | 'add' | 'del'
export interface DiffLine {
  kind: DiffLineKind
  text: string
}
export interface LineDiff {
  lines: DiffLine[]
  added: number
  removed: number
  /** True when the inputs were too large to diff line by line (whole replace shown). */
  truncated?: boolean
}

/** Past this many lines on either side the O(n·m) table is not worth it. */
export const LINE_DIFF_MAX_LINES = 400

function splitLines(s: string): string[] {
  if (!s) return []
  const lines = s.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function lineDiff(oldText: string, newText: string): LineDiff {
  const a = splitLines(oldText)
  const b = splitLines(newText)
  if (a.length > LINE_DIFF_MAX_LINES || b.length > LINE_DIFF_MAX_LINES) {
    return {
      lines: [...a.map((text) => ({ kind: 'del' as const, text })), ...b.map((text) => ({ kind: 'add' as const, text }))],
      added: b.length,
      removed: a.length,
      truncated: true
    }
  }
  // LCS table (a.length+1) × (b.length+1), then walk back.
  const n = a.length
  const m = b.length
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  let added = 0
  let removed = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i]! })
      i++; j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push({ kind: 'del', text: a[i]! }); removed++; i++
    } else {
      lines.push({ kind: 'add', text: b[j]! }); added++; j++
    }
  }
  while (i < n) { lines.push({ kind: 'del', text: a[i]! }); removed++; i++ }
  while (j < m) { lines.push({ kind: 'add', text: b[j]! }); added++; j++ }
  return { lines, added, removed }
}
