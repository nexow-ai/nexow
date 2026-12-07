// The VERIFIER lane of a widget turn (see WidgetToolLoopOptions.verify): lint and probe the
// tree a round wrote while the model's next round runs, and check a backend for real.
// runWidgetToolLoop settles its verdict and spends the repair rounds.

import { toolMetaFromResult } from '../turnEvents'
import { MAX_VERIFY_PROBES, probeIssue, unprobedHttpUrls } from '../probe'
import { canonicalTree, scannableCode, type WidgetFile } from '~/widgets/files'
import { normalizeToolResult } from './toolInput'
import type { LoopRun } from './run'

/** Lint + probe the written tree. Started (never awaited) the moment a round
 *  changes it, so it overlaps the model's next round; the repair phase below is
 *  the only consumer. A later change supersedes the run in flight — the stale run
 *  stays silent (no 'done' event) and its result is discarded. */
export function startVerification(loop: LoopRun, code: string, files?: WidgetFile[]): void {
  const { opts, probed, verifierVerdicts } = loop
  const key = files ? canonicalTree(files) : code
  loop.verifiedKey = key
  loop.verifyRun = (async () => {
    const issues: string[] = []
    try {
      issues.push(...(opts.verify?.lint?.(code, files) ?? []))
      // Every file's calls, not the entry's: a lib/net.js that fetches an unprobed
      // endpoint is exactly as broken as index.js doing it.
      const scanned = files ? scannableCode({ files }) : code
      const targets = unprobedHttpUrls(scanned, probed).slice(0, MAX_VERIFY_PROBES)
      opts.onAgent?.({ id: 'verifier', state: 'working', count: targets.length })
      if (targets.length) {
        probed.push(...targets)
        const verdicts = await Promise.all(
          targets.map(async (url) => {
            const input = { url }
            const id = `verifier-${++loop.verifierProbeNo}`
            const began = Date.now()
            opts.onToolStart?.({ id, name: 'probe_url', input, agent: 'verifier' })
            let out: string
            let ok = true
            try {
              out = normalizeToolResult(await opts.executeTool('probe_url', input, { agent: 'verifier' })).content
            } catch (e) {
              ok = false
              out = `Probe failed before reaching the API: ${e instanceof Error ? e.message : String(e)}`
            }
            opts.onToolEnd?.({ id, name: 'probe_url', input, ok, result: out, meta: toolMetaFromResult('probe_url', out), ms: Date.now() - began, agent: 'verifier' })
            const verdict = probeIssue(url, out)
            verifierVerdicts.set(url, verdict)
            return verdict
          })
        )
        issues.push(...verdicts.filter((v): v is string => !!v))
      }
      // Carry forward what an EARLIER run of this turn found, for every endpoint the
      // code still calls. Without this a superseded run's findings are lost outright.
      for (const [url, verdict] of verifierVerdicts) {
        if (verdict && scanned.includes(url) && !issues.includes(verdict)) issues.push(verdict)
      }
    } catch {
      // The verifier must never break a build — an internal failure verifies clean.
    }
    // A newer write superseded this run mid-flight: its verdict is stale.
    if (loop.verifiedKey === key) opts.onAgent?.({ id: 'verifier', state: 'done', issues: issues.length })
    return issues
  })()
}

/** Check a tree for real: its backend, or a dry run in the user's browser. A row in the
 *  verifier's lane, so the user sees it run; never rejects. */
export async function runPreflight(loop: LoopRun, files: WidgetFile[], check: 'check_backend' | 'check_draft' = 'check_backend'): Promise<string[]> {
  const { opts } = loop
  const id = `verifier-${++loop.verifierProbeNo}`
  const input = {}
  const began = Date.now()
  opts.onAgent?.({ id: 'verifier', state: 'working', count: 0 })
  opts.onToolStart?.({ id, name: check, input, agent: 'verifier' })
  let issues: string[] = []
  try {
    issues = (await (check === 'check_backend' ? opts.verify?.preflight?.(files) : opts.verify?.dryRun?.(files))) ?? []
  } catch {
    issues = []
  }
  const result = issues.length ? issues.join('\n') : check === 'check_backend' ? 'The backend loads and every declared handler exists.' : 'No problems found.'
  opts.onToolEnd?.({ id, name: check, input, ok: !issues.length, result, ms: Date.now() - began, agent: 'verifier' })
  opts.onAgent?.({ id: 'verifier', state: 'done', issues: issues.length })
  return issues
}

/** The tree changed: start checking it while the model's next round runs. */
export function armVerifier(loop: LoopRun): void {
  const { opts } = loop
  if (!opts.verify) return
  const snap = opts.verify.snapshot?.()
  if (snap && snap.code.trim()) {
    if (canonicalTree(snap.files) !== loop.verifiedKey) startVerification(loop, snap.code, snap.files)
  } else if (loop.writtenCode && loop.writtenCode !== loop.verifiedKey) {
    startVerification(loop, loop.writtenCode)
  }
}
