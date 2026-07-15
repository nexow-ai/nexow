// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  FIELD_CAPS,
  RATE_RULES,
  MAX_BODY_BYTES,
  guardScope,
  validateWidgetGenerateBody,
  validateWidgetChatBody,
  validateLinkGenerateBody,
  validateTitleBody,
  validateReportBody
} from '~~/server/utils/requestGuards'

describe('guardScope', () => {
  it('maps codegen routes to the codegen scope', () => {
    expect(guardScope('/api/widgets/generate')).toBe('codegen')
    expect(guardScope('/api/links/generate')).toBe('codegen')
  })
  it('maps the title route to its own scope', () => {
    expect(guardScope('/api/widgets/title')).toBe('title')
    expect(guardScope('/api/widgets/title?x=1')).toBe('title')
  })
  it('maps connection routes to the connection scope', () => {
    expect(guardScope('/api/connections/binance')).toBe('connection')
    expect(guardScope('/api/connections/oanda')).toBe('connection')
  })
  it('maps web embed routes to the embed scope', () => {
    expect(guardScope('/api/embeds/web/check')).toBe('embed')
    expect(guardScope('/api/embeds/web/server?x=1')).toBe('embed')
  })
  it('maps community routes to the community scope', () => {
    expect(guardScope('/api/community/report')).toBe('community')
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
  it('rejects too many conversation turns with 413', () => {
    const messages = Array.from({ length: FIELD_CAPS.historyItems + 1 }, () => ({ role: 'user', content: 'h' }))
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
