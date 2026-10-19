// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { BROWSER_TOOL_CANCELLED_RESULT, createSerialQueue, waitForBrowserTool, type BrowserToolDb } from '~~/server/utils/widgetBrowserTool'
import { BROWSER_TOOL_TIMEOUT_RESULT, type PendingBrowserTool } from '~/codegen/replTool'

// The loop parks the call on the row and polls; the tab answers out of band. A fake row
// stands in for the table so the protocol is tested without a database.
function fakeDb(script: { answerAfterPolls?: number; result?: string; cancelAfterPolls?: number } = {}) {
  const row: { pending_tool: unknown; cancelled_at: string | null } = { pending_tool: null, cancelled_at: null }
  const updates: unknown[] = []
  let polls = 0
  const db: BrowserToolDb = {
    from: () => ({
      update: (values) => ({
        eq: async () => {
          updates.push(values.pending_tool)
          row.pending_tool = values.pending_tool
          return {}
        }
      }),
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            polls++
            if (script.cancelAfterPolls && polls >= script.cancelAfterPolls) row.cancelled_at = 'now'
            if (script.answerAfterPolls && polls >= script.answerAfterPolls && row.pending_tool) {
              row.pending_tool = { ...(row.pending_tool as PendingBrowserTool), result: script.result ?? 'result (number): 42', answeredAt: 1 }
            }
            return { data: { ...row } }
          }
        })
      })
    })
  }
  return { db, row, updates, polls: () => polls }
}
const ask: PendingBrowserTool = { toolUseId: 'tu_1', name: 'run_js', input: { code: 'return 42' }, askedAt: 1 }
const fast = { pollMs: 1, timeoutMs: 50 }

describe('waitForBrowserTool', () => {
  it('parks the ask, returns the tab\'s answer, and clears the row afterwards', async () => {
    const f = fakeDb({ answerAfterPolls: 2 })
    await expect(waitForBrowserTool(f.db, 'job', ask, fast)).resolves.toBe('result (number): 42')
    expect(f.updates[0]).toEqual(ask)
    expect(f.updates[f.updates.length - 1]).toBeNull()
    expect(f.polls()).toBe(2)
  })
  it('times out into an error RESULT the model can read, and still clears the row', async () => {
    const f = fakeDb()
    await expect(waitForBrowserTool(f.db, 'job', ask, fast)).resolves.toBe(BROWSER_TOOL_TIMEOUT_RESULT)
    expect(f.row.pending_tool).toBeNull()
  })
  it('a cancelled job or an aborted turn stops waiting', async () => {
    const f = fakeDb({ cancelAfterPolls: 1 })
    await expect(waitForBrowserTool(f.db, 'job', ask, fast)).resolves.toBe(BROWSER_TOOL_CANCELLED_RESULT)
    const ac = new AbortController()
    ac.abort()
    await expect(waitForBrowserTool(fakeDb().db, 'job', ask, { ...fast, signal: ac.signal })).resolves.toBe(BROWSER_TOOL_CANCELLED_RESULT)
  })
  it('ignores an answer stamped for a different call', async () => {
    // The row carries an answer, but for another tool_use id: never ours.
    const foreign: PendingBrowserTool = { ...ask, toolUseId: 'tu_other', result: 'result (number): 7', answeredAt: 1 }
    const db: BrowserToolDb = {
      from: () => ({
        update: () => ({ eq: async () => ({}) }),
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { pending_tool: foreign, cancelled_at: null } }) }) })
      })
    }
    await expect(waitForBrowserTool(db, 'job', ask, { ...fast, timeoutMs: 5 })).resolves.toBe(BROWSER_TOOL_TIMEOUT_RESULT)
  })
})

describe('createSerialQueue', () => {
  it('runs tasks one at a time in order, and a failure does not stop the queue', async () => {
    const q = createSerialQueue()
    const log: string[] = []
    const task = (tag: string, ms: number, fail = false) => () => new Promise<string>((resolve, reject) => {
      log.push(`start:${tag}`)
      setTimeout(() => { log.push(`end:${tag}`); fail ? reject(new Error(tag)) : resolve(tag) }, ms)
    })
    const results = await Promise.allSettled([q(task('a', 15)), q(task('b', 1, true)), q(task('c', 1))])
    expect(log).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c'])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
  })
})
