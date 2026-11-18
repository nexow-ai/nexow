// @vitest-environment node

import { describe, expect, it } from 'vitest'
import { bearerTokenFromAuthorization, widgetEmbedFromDocs } from '~~/server/utils/widgetEmbed'

describe('bearerTokenFromAuthorization', () => {
  it('extracts bearer tokens case-insensitively', () => {
    expect(bearerTokenFromAuthorization('Bearer abc.def')).toBe('abc.def')
    expect(bearerTokenFromAuthorization('bearer token')).toBe('token')
  })

  it('rejects missing or non-bearer headers', () => {
    expect(bearerTokenFromAuthorization(null)).toBeNull()
    expect(bearerTokenFromAuthorization('Basic nope')).toBeNull()
  })
})

describe('widgetEmbedFromDocs', () => {
  it('captures exact source-row revisions only for collaboration CAS reads', () => {
    const head = { data: { activeVersionId: 'v1' }, updated_at: '2026-11-15T12:00:00.123456Z' }
    const rows = [{ doc_id: 'widget-1:v1', data: { version: { id: 'v1', prompt: 'private prompt', code: 'render()', createdAt: 1 } }, updated_at: '2026-11-15T12:00:00.234567Z' }]
    expect(widgetEmbedFromDocs('widget-1', head, rows)?.sourceRevision).toBeUndefined()
    expect(widgetEmbedFromDocs('widget-1', head, rows, null, [], true)?.sourceRevision).toEqual({ headUpdatedAt: head.updated_at, activeVersionId: 'v1', versionId: 'v1', versionDocId: 'widget-1:v1', versionUpdatedAt: rows[0]!.updated_at })
    expect(JSON.stringify(widgetEmbedFromDocs('widget-1', head, rows, null, [], true)?.sourceRevision)).not.toContain('private prompt')
  })
  it('pins inline sources to their head and distinguishes a fallback version from the active pointer', () => {
    expect(widgetEmbedFromDocs('widget-1', { data: { activeVersionId: 'missing', versions: [{ id: 'v1', code: 'render()', createdAt: 1 }] }, updated_at: '2026-11-15T12:00:00.123456Z' }, [], null, [], true)?.sourceRevision).toEqual({ headUpdatedAt: '2026-11-15T12:00:00.123456Z', activeVersionId: 'missing', versionId: 'v1', versionDocId: null, versionUpdatedAt: null })
  })
  it('uses the active child version when the widget is split across user_docs rows', () => {
    const embed = widgetEmbedFromDocs(
      'widget-1',
      {
        data: { activeVersionId: 'v2', meta: { name: 'Revenue monitor' } },
        deleted: false,
        updated_at: '2026-09-08T10:00:00Z'
      },
      [
        { data: { version: { id: 'v1', prompt: 'old', code: 'old()', createdAt: 1 } }, deleted: false },
        {
          data: { version: { id: 'v2', prompt: 'new', code: 'render()', files: [{ path: 'index.js', code: 'render()' }], createdAt: 2 } },
          deleted: false
        }
      ],
      {
        data: { widgetId: 'widget-1', state: { filter: 'open' } },
        deleted: false,
        // Runtime hydration must carry the exact CAS token of every saved row.
        updated_at: '2026-09-08T10:00:01Z'
      },
      [
        {
          collection: 'widget-data',
          doc_id: 'widget-1:task-1',
          data: { widgetId: 'widget-1', key: 'task-1', value: { done: false }, updatedAt: 2 },
          deleted: false,
          updated_at: '2026-09-08T10:00:02Z'
        }
      ]
    )

    expect(embed).toMatchObject({
      id: 'widget-1',
      versionId: 'v2',
      title: 'Revenue monitor',
      code: 'render()',
      state: { filter: 'open' },
      updatedAt: '2026-09-08T10:00:00Z'
    })
    expect(embed?.files).toHaveLength(1)
    expect(embed?.storeItems).toEqual([
      { widgetId: 'widget-1', key: 'task-1', value: { done: false }, updatedAt: 2 }
    ])
    expect(embed).toMatchObject({ persistenceLoaded: true, stateRevision: '2026-09-08T10:00:01Z', storeRevisions: { 'task-1': '2026-09-08T10:00:02Z' } })
  })

  it('falls back to legacy inline versions and picks the newest runnable version', () => {
    const embed = widgetEmbedFromDocs(
      'widget-1',
      {
        data: {
          versions: [
            { id: 'v1', prompt: 'first', code: 'first()', createdAt: 1 },
            { id: 'v2', prompt: 'second', code: 'second()', createdAt: 2 }
          ],
          activeVersionId: 'missing'
        },
        deleted: false
      },
      []
    )

    expect(embed?.versionId).toBe('v2')
    expect(embed?.code).toBe('second()')
  })

  it('carries the venues the runtime recorded on the head, for the connections scope', () => {
    const version = { version: { id: 'v1', prompt: 'p', code: 'x()', createdAt: 1 } }
    const embed = widgetEmbedFromDocs(
      'widget-1',
      { data: { activeVersionId: 'v1', venues: ['oanda', '', 7, 'finnhub'] }, deleted: false },
      [{ data: version, deleted: false }]
    )
    expect(embed?.venues).toEqual(['oanda', 'finnhub'])

    const none = widgetEmbedFromDocs('widget-1', { data: { activeVersionId: 'v1' }, deleted: false }, [{ data: version, deleted: false }])
    expect(none).not.toHaveProperty('venues')
  })

  it('names the ctx.scores board: the head lineage, else the widget id', () => {
    const version = { id: 'v1', prompt: '', code: 'render()', createdAt: 1 }
    const withLineage = widgetEmbedFromDocs(
      'widget-1',
      { data: { activeVersionId: 'v1', lineage: { id: '6f1c2a40-0000-4000-8000-000000000001' } }, deleted: false },
      [{ data: { version }, deleted: false }]
    )
    expect(withLineage?.gameKey).toBe('6f1c2a40-0000-4000-8000-000000000001')
    const legacy = widgetEmbedFromDocs('widget-1', { data: { activeVersionId: 'v1' }, deleted: false }, [{ data: { version }, deleted: false }])
    expect(legacy?.gameKey).toBe('widget-1')
  })

  it('does not expose deleted or empty widgets', () => {
    expect(widgetEmbedFromDocs('widget-1', { data: {}, deleted: true }, [])).toBeNull()
    expect(widgetEmbedFromDocs('widget-1', { data: { activeVersionId: null }, deleted: false }, [])).toBeNull()
  })
  it('renders a widget whose head row is missing from its newest version (as the web client does)', () => {
    const version = { id: 'v2', prompt: 'p', code: 'newest()', createdAt: 20 }
    const older = { id: 'v1', prompt: 'p', code: 'old()', createdAt: 10 }
    const payload = widgetEmbedFromDocs('widget-1', null, [{ data: { version: older }, deleted: false }, { data: { version }, deleted: false }])
    expect(payload?.code).toBe('newest()')
    expect(payload?.versionId).toBe('v2')
  })

  it('still treats a deleted head as a deleted widget', () => {
    const version = { id: 'v1', prompt: 'p', code: 'x()', createdAt: 1 }
    expect(widgetEmbedFromDocs('widget-1', { data: null, deleted: true }, [{ data: { version }, deleted: false }])).toBeNull()
  })

  it('shows nothing when there is neither a head nor a version to show', () => {
    expect(widgetEmbedFromDocs('widget-1', null, [])).toBeNull()
  })
})
