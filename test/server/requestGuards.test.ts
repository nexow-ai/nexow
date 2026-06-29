// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  FIELD_CAPS,
  guardScope,
  validateWidgetGenerateBody,
  validateLinkGenerateBody,
  validateTitleBody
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
  it('maps connector routes to the connector scope', () => {
    expect(guardScope('/api/connectors/binance')).toBe('connector')
    expect(guardScope('/api/connectors/oanda')).toBe('connector')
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
