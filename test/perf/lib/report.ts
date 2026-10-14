// Console table + JSON artefact for the e2e perf suite.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { worst, type Finding, type Grade } from './stats'

export const OUT_DIR = process.env.PERF_OUT || '.perf'

const ICON: Record<Grade, string> = { 'GOOD': '✓', 'NEEDS IMPROVEMENT': '~', 'BAD': '✗' }

export function formatFindings(findings: Finding[]): string {
  const L: string[] = ['', '  E2E PERFORMANCE', '  ' + '─'.repeat(86)]
  let scenario = ''
  for (const f of findings) {
    if (f.scenario !== scenario) {
      scenario = f.scenario
      L.push('', `  ${scenario}`)
    }
    const v = `${f.value}${f.unit && f.unit !== 'nodes' ? ' ' + f.unit : f.unit === 'nodes' ? '' : ''}`
    L.push(`    ${ICON[f.grade]} ${f.metric.padEnd(22)}${v.padStart(12)}   ${f.grade}${f.hint ? '   ← ' + f.hint : ''}`)
  }
  const overall = worst(findings.map(f => f.grade))
  const bad = findings.filter(f => f.grade === 'BAD')
  L.push('', '  ' + '─'.repeat(86), `  OVERALL: ${overall}  (${findings.length} checks, ${bad.length} bad)`)
  if (bad.length) {
    L.push('', '  BOTTLENECKS, worst first:')
    for (const f of bad) L.push(`    • ${f.scenario} — ${f.metric} ${f.value}${f.unit}${f.hint ? ' — ' + f.hint : ''}`)
  }
  L.push('')
  return L.join('\n')
}

export async function writeReport(label: string, payload: unknown): Promise<string> {
  await mkdir(OUT_DIR, { recursive: true })
  const file = join(OUT_DIR, `e2e-${label}.json`)
  await writeFile(file, JSON.stringify(payload, null, 2))
  return file
}
