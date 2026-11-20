// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { BUILD_HEARTBEAT_MS, BUILD_LEASE_MS } from '~~/server/utils/widgetBuildJobs'
import { AI_STREAM_STALL_MS, AI_STREAM_BUILD_STALL_MS, BUILD_STREAM_KEEPALIVE_MS } from '~/codegen/streamWatchdog'
import {
  FIELD_CAPS,
  RATE_RULES,
  CODEGEN_TIMEOUT_MS,
  WIDGET_BUILD_TIMEOUT_MS,
  WIDGET_BUILD_SLICE_MS,
  WIDGET_BUILD_STALL_MS,
  WIDGET_BUILD_ATTACHED_MAX_MS,
  DETACH_MAX_REMAINING_MS,
  MAX_BODY_BYTES,
  guardScope,
  chatInputChars,
  validateWidgetGenerateBody,
  validateWidgetChatBody,
  validateLinkGenerateBody,
  validateTitleBody,
  validateReportBody,
  validateWidgetReportBody,
  validateWidgetLikeBody,
  validateCopilotReportBody,
  validateCopilotLikeBody
} from '~~/server/utils/requestGuards'
import { MAX_FILES, MAX_FILE_CHARS, MAX_TREE_CHARS } from '~/widgets/files'
import { BROWSER_TOOL_TIMEOUT_MS } from '~/codegen/replTool'

describe('guardScope', () => {
  it('maps codegen routes to the codegen scope', () => {
    expect(guardScope('/api/widgets/generate')).toBe('codegen')
    expect(guardScope('/api/links/generate')).toBe('codegen')
  })
  it('maps the title route to its own scope', () => {
    expect(guardScope('/api/widgets/title')).toBe('title')
    expect(guardScope('/api/widgets/title?x=1')).toBe('title')
  })
  it('maps the build-report route to its own scope, not the codegen catch-all', () => {
    expect(guardScope('/api/widgets/report')).toBe('buildReport')
    expect(guardScope('/api/widgets/report?x=1')).toBe('buildReport')
  })
  it('maps the build-like route to its own scope, not the codegen catch-all', () => {
    expect(guardScope('/api/widgets/like')).toBe('buildLike')
    expect(guardScope('/api/widgets/like?x=1')).toBe('buildLike')
  })
  it('carves widget app deployments out of the /api/widgets/ codegen catch-all', () => {
    // A deploy spends no AI tokens; inheriting the codegen scope would let the
    // platform-codegen kill-switch block deploys and every ctx.backend.call.
    expect(guardScope('/api/widgets/apps/deploy')).toBe('widgetApp')
    expect(guardScope('/api/widgets/apps/call?x=1')).toBe('widgetApp')
    expect(guardScope('/api/widgets/apps/status')).toBe('widgetApp')
  })
  it('maps Copilot report/like out of the /api/copilot/ codegen catch-all', () => {
    expect(guardScope('/api/copilot/report')).toBe('buildReport')
    expect(guardScope('/api/copilot/report?x=1')).toBe('buildReport')
    expect(guardScope('/api/copilot/like')).toBe('buildLike')
    expect(guardScope('/api/copilot/like?x=1')).toBe('buildLike')
    expect(guardScope('/api/copilot/stream')).toBe('codegen')
  })
  it('gives a run\'s housekeeping routes their own token-free scope', () => {
    // Stop, the trade confirmation, lane stops and the app tools' browser calls spend no
    // tokens; a voice session makes several a second, which codegen's 20/min can't hold.
    expect(guardScope('/api/copilot/runs/abc/calls/tu%3A1/answer')).toBe('copilotRuns')
    expect(guardScope('/api/copilot/runs/abc/calls/tu%3A1/claim')).toBe('copilotRuns')
    expect(guardScope('/api/copilot/runs/abc/confirm')).toBe('copilotRuns')
    expect(guardScope('/api/copilot/runs/abc/cancel')).toBe('copilotRuns')
    expect(guardScope('/api/copilot/run')).toBe('codegen')
    expect(RATE_RULES.copilotRuns.limit).toBeGreaterThanOrEqual(120)
    expect(MAX_BODY_BYTES.copilotRuns).toBeGreaterThanOrEqual(2 * 1024 * 1024)
  })
  it('maps connection routes to the connection scope', () => {
    expect(guardScope('/api/connections/binance')).toBe('connection')
    expect(guardScope('/api/connections/oanda')).toBe('connection')
  })
  it('carves the Firecrawl scrape route into its own scope, separate from trading connectors', () => {
    // A spamming ctx.data.scrape loop must not exhaust the same budget a real
    // trading call (oanda, alpaca, …) on the same dashboard/IP depends on.
    expect(guardScope('/api/connections/firecrawl')).toBe('scrape')
    expect(guardScope('/api/connections/firecrawl?x=1')).toBe('scrape')
  })
  it('maps web embed routes to the embed scope', () => {
    expect(guardScope('/api/embeds/web/check')).toBe('embed')
    expect(guardScope('/api/embeds/web/server?x=1')).toBe('embed')
    // Session bookkeeping has its own bucket: a release refused for budget leaves a browser billing.
    expect(guardScope('/api/embeds/web/release')).toBe('embedSession')
    expect(guardScope('/api/embeds/web/remote-browser')).toBe('embed')
  })
  it('maps community routes to the community scope', () => {
    expect(guardScope('/api/community/report')).toBe('community')
    expect(guardScope('/api/newsletter')).toBe('community')
    expect(guardScope('/api/nexow/replies/kick')).toBe('community')

  })
  it('maps phone routes to the phone scope and leaves the Twilio webhooks unguarded', () => {
    expect(guardScope('/api/phones')).toBe('phone')
    expect(guardScope('/api/phones/abc/power?x=1')).toBe('phone')
    expect(guardScope('/api/phones/abc/heartbeat')).toBe('phone')
    // Signature-authenticated, from Twilio's egress — like the Stripe webhook.
    expect(guardScope('/api/phones/twilio/sms')).toBeNull()
    expect(guardScope('/api/phones/twilio/voice')).toBeNull()
    expect(RATE_RULES.phone.limit).toBeGreaterThan(0)
    expect(MAX_BODY_BYTES.phone).toBeLessThanOrEqual(8 * 1024)
  })
  it('maps the badge reward claim to the billing budget — it grants into the same ledger', () => {
    expect(guardScope('/api/reputation/claim-rewards')).toBe('billing')
    expect(guardScope('/api/reputation/claim-rewards?x=1')).toBe('billing')
  })
  it('maps auth routes to the auth scope', () => {
    expect(guardScope('/api/auth/exists')).toBe('auth')
    expect(guardScope('/api/auth/exists?x=1')).toBe('auth')
  })
  it('has a rate rule and a tight body cap for the auth scope', () => {
    expect(RATE_RULES.auth.limit).toBeGreaterThan(0)
    expect(MAX_BODY_BYTES.auth).toBeLessThanOrEqual(8 * 1024) // small — email only
  })
  it('ignores a trailing query string', () => {
    expect(guardScope('/api/widgets/generate?x=1')).toBe('codegen')
  })
  it('returns null for unguarded paths', () => {
    expect(guardScope('/api/health')).toBeNull()
    expect(guardScope('/')).toBeNull()
  })
})

describe('validateWidgetGenerateBody', () => {
  it('passes a normal body', () => {
    expect(validateWidgetGenerateBody({ prompt: 'a chart', providers: [{ id: 'oanda' }] })).toBeNull()
  })
  it('passes an empty/missing body', () => {
    expect(validateWidgetGenerateBody(undefined)).toBeNull()
    expect(validateWidgetGenerateBody({})).toBeNull()
  })
  it('rejects an oversized prompt with 413', () => {
    const v = validateWidgetGenerateBody({ prompt: 'x'.repeat(FIELD_CAPS.prompt + 1) })
    expect(v).toMatchObject({ statusCode: 413 })
    expect(v!.message).toContain('prompt')
  })
  it('rejects oversized previousCode', () => {
    const v = validateWidgetGenerateBody({ prompt: 'ok', previousCode: 'x'.repeat(FIELD_CAPS.code + 1) })
    expect(v).toMatchObject({ statusCode: 413 })
    expect(v!.message).toContain('previousCode')
  })
  it('rejects too many history items', () => {
    const history = Array.from({ length: FIELD_CAPS.historyItems + 1 }, () => ({ prompt: 'h' }))
    expect(validateWidgetGenerateBody({ prompt: 'ok', history })).toMatchObject({ statusCode: 413 })
  })
  it('rejects an oversized history item prompt', () => {
    const history = [{ prompt: 'x'.repeat(FIELD_CAPS.historyPrompt + 1) }]
    const v = validateWidgetGenerateBody({ prompt: 'ok', history })
    expect(v!.message).toContain('history.prompt')
  })
  it('rejects too many providers and too many docIndex entries', () => {
    expect(
      validateWidgetGenerateBody({ prompt: 'ok', providers: new Array(FIELD_CAPS.providers + 1).fill({}) })
    ).toMatchObject({ statusCode: 413 })
    expect(
      validateWidgetGenerateBody({ prompt: 'ok', docIndex: new Array(FIELD_CAPS.docIndex + 1).fill({ paths: [] }) })
    ).toMatchObject({ statusCode: 413 })
  })
  it('rejects a docIndex entry with too many paths', () => {
    const docIndex = [{ id: 'x', name: 'X', paths: new Array(FIELD_CAPS.docPaths + 1).fill('p') }]
    const v = validateWidgetGenerateBody({ prompt: 'ok', docIndex })
    expect(v!.message).toContain('docIndex.paths')
  })
})

describe('validateWidgetChatBody', () => {
  it('passes a normal chat body', () => {
    expect(
      validateWidgetChatBody({
        messages: [
          { role: 'user', content: 'a chart' },
          { role: 'assistant', content: 'which venue?' }
        ],
        label: 'a chart'
      })
    ).toBeNull()
  })
  // The array is [stable context, ...the thread, this turn], so the cap has to leave
  // historyItems for the THREAD. Counting the client's framing message against the
  // user's share would cost them a turn of conversation — a 413 a turn early, on a
  // thread nothing trims.
  it('still allows a full-length thread once the leading context message is added', () => {
    const messages = Array.from({ length: FIELD_CAPS.historyItems + 1 }, () => ({ role: 'user', content: 'h' }))
    expect(validateWidgetChatBody({ messages })).toBeNull()
  })
  // These move together or not at all. A build runs as SLICES: the soft clock hands over
  // before the backstop, and the backstop fits a Cloudflare cron invocation (15 min) with
  // room for the persist. The job lease is RENEWED by a heartbeat, so it only has to
  // outlast a couple of missed beats (a live run is never claimed twice). The client's
  // silence deadline has to outlast the stream's KEEPALIVE — a live slice is never quiet
  // longer than that — so the guard catches dead connections, never long builds.
  it('keeps the slice clocks, the job lease and the client stall window ordered', () => {
    expect(WIDGET_BUILD_TIMEOUT_MS).toBeGreaterThan(CODEGEN_TIMEOUT_MS)
    expect(WIDGET_BUILD_TIMEOUT_MS).toBeGreaterThan(WIDGET_BUILD_SLICE_MS)
    expect(WIDGET_BUILD_TIMEOUT_MS).toBeLessThanOrEqual(15 * 60_000 - 2 * 60_000)
    expect(BUILD_LEASE_MS).toBeGreaterThan(2 * BUILD_HEARTBEAT_MS)
    // An ATTACHED slice is cut only when STUCK: the stall window must clear the longest
    // legitimate silent wait (a browser tool round trip) with room, and sit far under the
    // attached runaway cap.
    expect(WIDGET_BUILD_STALL_MS).toBeGreaterThan(4 * BROWSER_TOOL_TIMEOUT_MS)
    expect(WIDGET_BUILD_ATTACHED_MAX_MS).toBeGreaterThan(4 * WIDGET_BUILD_TIMEOUT_MS)
    expect(AI_STREAM_BUILD_STALL_MS).toBeGreaterThan(3 * BUILD_STREAM_KEEPALIVE_MS)
    // The shared window still covers every OTHER route's deadline.
    expect(AI_STREAM_STALL_MS).toBeGreaterThan(CODEGEN_TIMEOUT_MS)
    // A detached finish must fit inside waitUntil's ~30s extension.
    expect(DETACH_MAX_REMAINING_MS).toBeLessThan(30_000)
  })

  it('rejects too many conversation turns with 413', () => {
    const messages = Array.from({ length: FIELD_CAPS.historyItems + 2 }, () => ({ role: 'user', content: 'h' }))
    expect(validateWidgetChatBody({ messages })).toMatchObject({ statusCode: 413 })
  })
  it('rejects an oversized message content', () => {
    const messages = [{ role: 'user', content: 'x'.repeat(FIELD_CAPS.code + 1) }]
    const v = validateWidgetChatBody({ messages })
    expect(v).toMatchObject({ statusCode: 413 })
    expect(v!.message).toContain('messages.content')
  })
  it('rejects an oversized label and too many docIndex paths', () => {
    expect(
      validateWidgetChatBody({ messages: [{ role: 'user', content: 'ok' }], label: 'x'.repeat(FIELD_CAPS.reportTitle + 1) })
    ).toMatchObject({ statusCode: 413 })
    const docIndex = [{ id: 'x', name: 'X', paths: new Array(FIELD_CAPS.docPaths + 1).fill('p') }]
    expect(validateWidgetChatBody({ messages: [{ role: 'user', content: 'ok' }], docIndex })).toMatchObject({
      statusCode: 413
    })
  })

  // A turn carrying attachments sends content BLOCKS instead of a string.
  it('passes a turn with an image block and a text block', () => {
    const messages = [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(1000) } },
          { type: 'text', text: 'copy this layout' }
        ]
      }
    ]
    expect(validateWidgetChatBody({ messages })).toBeNull()
  })
  it('rejects one oversized attachment', () => {
    const messages = [
      {
        role: 'user',
        content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'A'.repeat(FIELD_CAPS.attachmentBase64 + 1) } }
        ]
      }
    ]
    const v = validateWidgetChatBody({ messages })
    expect(v).toMatchObject({ statusCode: 413 })
    expect(v!.message).toContain('messages.content.source.data')
  })
  it('rejects attachments that are only oversized in aggregate', () => {
    // Each is under the per-file cap; together they are one character over.
    const each = Math.ceil(FIELD_CAPS.attachmentsBase64Total / 2) + 1
    const block = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(each) } }
    const v = validateWidgetChatBody({ messages: [{ role: 'user', content: [block, block] }] })
    expect(v).toMatchObject({ statusCode: 413 })
    expect(v!.message).toContain('attachments')
  })
  it('rejects too many blocks in one turn', () => {
    const content = Array.from({ length: FIELD_CAPS.messageBlocks + 1 }, () => ({ type: 'text', text: 'x' }))
    expect(validateWidgetChatBody({ messages: [{ role: 'user', content }] })).toMatchObject({ statusCode: 413 })
  })
})

// The credit gate sizes its reserve from this. Base64 is ~50x denser per token
// than prose, so counting it verbatim would reserve a fortune for one screenshot.
describe('chatInputChars', () => {
  it('counts plain turns by their length', () => {
    expect(chatInputChars([{ role: 'user', content: 'abcde' }, { role: 'assistant', content: 'xy' }])).toBe(7)
  })
  it('counts a block turn as its text plus a discounted media weight', () => {
    const chars = chatInputChars([
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', data: 'A'.repeat(5200) } },
          { type: 'text', text: 'hello' }
        ]
      }
    ])
    // 5200 / 52 (image) + 5 (text)
    expect(chars).toBe(105)
  })
  it('weighs a PDF heavier than an image of the same encoded size', () => {
    const media = (type: string) => chatInputChars([
      { role: 'user', content: [{ type, source: { type: 'base64', data: 'A'.repeat(8000) } }] }
    ])
    expect(media('document')).toBeGreaterThan(media('image'))
  })
  it('shrugs off a malformed body', () => {
    expect(chatInputChars(undefined)).toBe(0)
    expect(chatInputChars([{ role: 'user' }, { role: 'user', content: 42 }])).toBe(0)
  })
})

describe('validateLinkGenerateBody', () => {
  it('passes a normal body', () => {
    expect(
      validateLinkGenerateBody({ prompt: 'wire them', source: { code: 'a' }, target: { code: 'b' } })
    ).toBeNull()
  })
  it('caps both endpoint code blocks', () => {
    const big = 'x'.repeat(FIELD_CAPS.code + 1)
    expect(validateLinkGenerateBody({ prompt: 'ok', source: { code: big } })).toMatchObject({ statusCode: 413 })
    expect(validateLinkGenerateBody({ prompt: 'ok', target: { code: big } })!.message).toContain('target.code')
  })
})

describe('validateTitleBody', () => {
  it('passes a short prompt and caps a long one', () => {
    expect(validateTitleBody({ prompt: 'name this' })).toBeNull()
    expect(validateTitleBody({ prompt: 'x'.repeat(FIELD_CAPS.prompt + 1) })).toMatchObject({ statusCode: 413 })
  })
})

describe('validateReportBody', () => {
  it('passes a normal report and a diagnostics-free one', () => {
    expect(validateReportBody({ title: 'Crash', description: 'It exploded', version: '1.0.0', diagnostics: 'Browser: X' })).toBeNull()
    expect(validateReportBody({ title: 'Crash', description: 'It exploded', version: null, diagnostics: null })).toBeNull()
  })
  it('caps the title, description, version and diagnostics with 413', () => {
    expect(
      validateReportBody({ title: 'x'.repeat(FIELD_CAPS.reportTitle + 1), description: 'ok' })
    ).toMatchObject({ statusCode: 413 })
    expect(
      validateReportBody({ title: 'ok', description: 'x'.repeat(FIELD_CAPS.reportDescription + 1) })!.message
    ).toContain('description')
    expect(
      validateReportBody({ title: 'ok', description: 'ok', version: 'x'.repeat(FIELD_CAPS.reportVersion + 1) })!.message
    ).toContain('version')
    expect(
      validateReportBody({ title: 'ok', description: 'ok', diagnostics: 'x'.repeat(FIELD_CAPS.reportDiagnostics + 1) })!.message
    ).toContain('diagnostics')
  })
})

describe('validateWidgetReportBody', () => {
  it('passes a plain report with no debug payload', () => {
    expect(validateWidgetReportBody({ widgetId: 'w1', message: 'Blank screen after it built.' })).toBeNull()
  })
  it('passes a report with a full debug payload', () => {
    expect(
      validateWidgetReportBody({
        widgetId: 'w1',
        messageId: 'm1',
        turnId: 't1',
        versionId: 'v1',
        message: 'Crashes on load.',
        includeDebug: true,
        debug: {
          prompt: 'a btc chart',
          code: 'export default { render() {} }',
          response: 'Built it!',
          thinking: 'reasoned about it',
          logs: [{ level: 'error', message: 'TypeError: x is undefined', time: 1 }]
        }
      })
    ).toBeNull()
  })
  it('caps the message with 413', () => {
    expect(
      validateWidgetReportBody({ widgetId: 'w1', message: 'x'.repeat(FIELD_CAPS.reportMessage + 1) })!.message
    ).toContain('message')
  })
  it('caps each debug field independently, naming it in the violation', () => {
    expect(
      validateWidgetReportBody({ widgetId: 'w1', message: 'ok', debug: { prompt: 'x'.repeat(FIELD_CAPS.prompt + 1) } })!.message
    ).toContain('debug.prompt')
    expect(
      validateWidgetReportBody({ widgetId: 'w1', message: 'ok', debug: { code: 'x'.repeat(FIELD_CAPS.code + 1) } })!.message
    ).toContain('debug.code')
    expect(
      validateWidgetReportBody({ widgetId: 'w1', message: 'ok', debug: { response: 'x'.repeat(FIELD_CAPS.reportResponse + 1) } })!.message
    ).toContain('debug.response')
    expect(
      validateWidgetReportBody({ widgetId: 'w1', message: 'ok', debug: { thinking: 'x'.repeat(FIELD_CAPS.reportThinking + 1) } })!.message
    ).toContain('debug.thinking')
  })
  it('caps the log array and each log line, so an opted-in report cannot smuggle an unbounded write', () => {
    const tooManyLogs = Array.from({ length: FIELD_CAPS.reportLogs + 1 }, (_, i) => ({ level: 'log', message: `${i}`, time: i }))
    expect(
      validateWidgetReportBody({ widgetId: 'w1', message: 'ok', debug: { logs: tooManyLogs } })!.message
    ).toContain('debug.logs')
    expect(
      validateWidgetReportBody({
        widgetId: 'w1',
        message: 'ok',
        debug: { logs: [{ level: 'log', message: 'x'.repeat(FIELD_CAPS.reportLogMessage + 1), time: 1 }] }
      })!.message
    ).toContain('debug.logs.message')
  })
})

describe('validateWidgetLikeBody', () => {
  it('passes a plain like', () => {
    expect(validateWidgetLikeBody({ widgetId: 'w1', versionId: 'v1' })).toBeNull()
  })
  it('passes a like with message/turn ids', () => {
    expect(
      validateWidgetLikeBody({ widgetId: 'w1', messageId: 'm1', turnId: 't1', versionId: 'v1' })
    ).toBeNull()
  })
  it('caps each id field independently, naming it in the violation', () => {
    expect(validateWidgetLikeBody({ widgetId: 'x'.repeat(129), versionId: 'v1' })!.message).toContain('widgetId')
    expect(validateWidgetLikeBody({ widgetId: 'w1', versionId: 'x'.repeat(129) })!.message).toContain('versionId')
    expect(validateWidgetLikeBody({ widgetId: 'w1', versionId: 'v1', messageId: 'x'.repeat(129) })!.message).toContain('messageId')
    expect(validateWidgetLikeBody({ widgetId: 'w1', versionId: 'v1', turnId: 'x'.repeat(129) })!.message).toContain('turnId')
  })
})

describe('validateCopilotReportBody', () => {
  it('passes a plain report with no debug payload', () => {
    expect(validateCopilotReportBody({ conversationId: 'c1', messageId: 'm1', message: 'Bad answer.' })).toBeNull()
  })
  it('passes a report with a full debug payload', () => {
    expect(
      validateCopilotReportBody({
        conversationId: 'c1',
        messageId: 'm1',
        message: 'Stuck on a tool.',
        includeDebug: true,
        debug: {
          prompt: 'summarize my widgets',
          response: 'Here they are.',
          thinking: 'listed widgets',
          events: '[tool done] widgets.list'
        }
      })
    ).toBeNull()
  })
  it('caps the message and each debug field independently', () => {
    expect(
      validateCopilotReportBody({ conversationId: 'c1', messageId: 'm1', message: 'x'.repeat(FIELD_CAPS.reportMessage + 1) })!.message
    ).toContain('message')
    expect(
      validateCopilotReportBody({ conversationId: 'c1', messageId: 'm1', message: 'ok', debug: { events: 'x'.repeat(FIELD_CAPS.reportEvents + 1) } })!.message
    ).toContain('debug.events')
  })
})

describe('validateCopilotLikeBody', () => {
  it('passes a plain like', () => {
    expect(validateCopilotLikeBody({ conversationId: 'c1', messageId: 'm1' })).toBeNull()
  })
  it('caps each id field independently', () => {
    expect(validateCopilotLikeBody({ conversationId: 'x'.repeat(129), messageId: 'm1' })!.message).toContain('conversationId')
    expect(validateCopilotLikeBody({ conversationId: 'c1', messageId: 'x'.repeat(129) })!.message).toContain('messageId')
  })
})

// `previousFiles` is the widget's file tree, sent so the route's file tools edit the REAL
// widget (seeded from nothing, every edit_file failed and an existing multi-file widget
// lost its libs). It is bounded by the same three numbers the client enforces.
describe('validateWidgetChatBody — previousFiles (the widget file tree)', () => {
  const messages = [{ role: 'user', content: 'split the helpers out' }]
  const file = (path: string, code = 'export const x = 1') => ({ path, code })

  it('pins the caps to the tree limits in app/widgets/files.ts', () => {
    expect(FIELD_CAPS.fileCount).toBe(MAX_FILES)
    expect(FIELD_CAPS.file).toBe(MAX_FILE_CHARS)
    expect(FIELD_CAPS.filesTotal).toBe(MAX_TREE_CHARS)
  })

  it('passes a normal tree', () => {
    expect(validateWidgetChatBody({ messages, previousFiles: [file('index.js'), file('lib/x.js')] })).toBeNull()
  })

  it('rejects too many files with 413', () => {
    const previousFiles = Array.from({ length: FIELD_CAPS.fileCount + 1 }, (_, i) => file(`lib/f${i}.js`))
    expect(validateWidgetChatBody({ messages, previousFiles })).toMatchObject({ statusCode: 413 })
  })

  it('rejects one oversized file and an oversized path', () => {
    const big = validateWidgetChatBody({ messages, previousFiles: [file('index.js', 'x'.repeat(FIELD_CAPS.file + 1))] })
    expect(big).toMatchObject({ statusCode: 413 })
    expect(big!.message).toContain('previousFiles.code')
    const path = validateWidgetChatBody({ messages, previousFiles: [file(`${'a'.repeat(121)}.js`)] })
    expect(path).toMatchObject({ statusCode: 413 })
    expect(path!.message).toContain('previousFiles.path')
  })

  it('rejects a tree whose files together exceed the tree cap', () => {
    // Four files each under the per-file cap, together over the tree cap.
    const previousFiles = Array.from({ length: 4 }, (_, i) => file(`lib/f${i}.js`, 'x'.repeat(FIELD_CAPS.file - 1)))
    const v = validateWidgetChatBody({ messages, previousFiles })
    expect(v).toMatchObject({ statusCode: 413 })
    expect(v!.message).toContain('previousFiles')
  })
})

// @-mentions: the composer sends the paths the user pointed at; the route inlines them.
// Bounded like every other list the body carries.
describe('validateWidgetChatBody — mentionedFiles', () => {
  it('passes a short list of short paths', () => {
    expect(validateWidgetChatBody({ messages: [{ role: 'user', content: 'x' }], mentionedFiles: ['index.js', 'lib/api.js'], plan: true })).toBeNull()
  })
  it('rejects too many mentions and an oversized path', () => {
    const many = Array.from({ length: FIELD_CAPS.mentionedFiles + 1 }, (_, i) => `f${i}.js`)
    expect(validateWidgetChatBody({ messages: [{ role: 'user', content: 'x' }], mentionedFiles: many })?.statusCode).toBe(413)
    expect(validateWidgetChatBody({ messages: [{ role: 'user', content: 'x' }], mentionedFiles: ['x'.repeat(FIELD_CAPS.mentionedPath + 1)] })?.statusCode).toBe(413)
  })
})

describe('widgetBuildSliceMs — the ops knob only ever shortens a slice', () => {
  it('defaults, clamps to [20s, default], and ignores junk', async () => {
    const { widgetBuildSliceMs } = await import('~~/server/utils/requestGuards')
    const prev = process.env.NEXOW_WIDGET_BUILD_SLICE_MS
    try {
      delete process.env.NEXOW_WIDGET_BUILD_SLICE_MS
      expect(widgetBuildSliceMs()).toBe(WIDGET_BUILD_SLICE_MS)
      process.env.NEXOW_WIDGET_BUILD_SLICE_MS = '60000'
      expect(widgetBuildSliceMs()).toBe(60_000)
      process.env.NEXOW_WIDGET_BUILD_SLICE_MS = '5'
      expect(widgetBuildSliceMs()).toBe(20_000)
      process.env.NEXOW_WIDGET_BUILD_SLICE_MS = String(WIDGET_BUILD_SLICE_MS * 10)
      expect(widgetBuildSliceMs()).toBe(WIDGET_BUILD_SLICE_MS)
      process.env.NEXOW_WIDGET_BUILD_SLICE_MS = 'soon'
      expect(widgetBuildSliceMs()).toBe(WIDGET_BUILD_SLICE_MS)
    } finally {
      if (prev === undefined) delete process.env.NEXOW_WIDGET_BUILD_SLICE_MS
      else process.env.NEXOW_WIDGET_BUILD_SLICE_MS = prev
    }
  })
})

describe('guardScope — the Stats tab network report (0206)', () => {
  it('has its own scope, never the codegen budget a build spends', () => {
    expect(guardScope('/api/widgets/activity/report')).toBe('widgetActivity')
    expect(guardScope('/api/widgets/activity/report?x=1')).toBe('widgetActivity')
    expect(guardScope('/api/widgets/generate')).toBe('codegen')
  })
})
