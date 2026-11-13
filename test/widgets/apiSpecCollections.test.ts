// specCollections reads the record's STORED spec — the Data tab and the hover footer ask it
// before anything has validated that spec (a synced doc, an old marketplace payload). So it
// must answer for whatever is there: nothing, a half-written endpoint, a bad name.
import { describe, it, expect } from 'vitest'
import { specCollections, type WidgetApiSpec } from '~/widgets/apiSpec'

describe('specCollections', () => {
  it('lists every records collection once, sorted', () => {
    const spec = {
      version: 1,
      controllers: [{
        name: 'c',
        endpoints: [
          { name: 'a', method: 'POST', auth: 'public', steps: [{ op: 'records.put', as: 'p', collection: 'waitlist', data: {} }] },
          { name: 'b', method: 'GET', auth: 'owner', steps: [
            { op: 'records.query', as: 'q', collection: 'votes' },
            { op: 'records.query', as: 'q2', collection: 'waitlist' },
            { op: 'transform', as: 't', from: [], pipeline: [] }
          ] }
        ]
      }]
    } as unknown as WidgetApiSpec
    expect(specCollections(spec)).toEqual(['votes', 'waitlist'])
  })

  it('answers empty for no spec, and skips what a stored spec gets wrong instead of throwing', () => {
    expect(specCollections(undefined)).toEqual([])
    expect(specCollections(null)).toEqual([])
    const broken = {
      version: 1,
      controllers: [{
        name: 'c',
        endpoints: [
          { name: 'no-steps', method: 'GET', auth: 'public' },
          { name: 'bad', method: 'POST', auth: 'public', steps: [null, { op: 'records.put', as: 'p', collection: 'Bad Name', data: {} }, { op: 'records.put', as: 'p2', collection: 'ok_one', data: {} }] }
        ]
      }]
    } as unknown as WidgetApiSpec
    expect(specCollections(broken)).toEqual(['ok_one'])
  })
})
