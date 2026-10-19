// @vitest-environment node
//
// CSV export of app collection rows. What a spreadsheet must be able to trust: RFC 4180
// quoting (commas, quotes and line breaks never split a cell), one level of nesting
// flattened into dotted columns, everything deeper kept whole as JSON, and a stable
// header order whether the caller fixes it or the rows decide it.
import { describe, it, expect } from 'vitest'
import { csvCell, csvColumns, flattenRow, rowsToCsv } from '~/widgets/apps/csv'

describe('csvCell', () => {
  it('leaves plain values bare and empties nulls', () => {
    expect(csvCell('abc')).toBe('abc')
    expect(csvCell(42)).toBe('42')
    expect(csvCell(true)).toBe('true')
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
  })

  it('quotes separators, quotes and line breaks, doubling embedded quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"')
    expect(csvCell('cr\rlf')).toBe('"cr\rlf"')
  })

  it('serialises arrays and objects as JSON (quoted, since JSON carries commas)', () => {
    expect(csvCell([1, 2])).toBe('"[1,2]"')
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"')
  })
})

describe('flattenRow / csvColumns', () => {
  it('flattens exactly one level', () => {
    expect(flattenRow({ id: 'r1', meta: { city: 'Vigo', geo: { lat: 1 } }, tags: ['a'] }))
      .toEqual({ 'id': 'r1', 'meta.city': 'Vigo', 'meta.geo': { lat: 1 }, 'tags': ['a'] })
  })

  it('orders columns by first appearance across rows', () => {
    expect(csvColumns([{ b: 1, a: 2 }, { c: 3, a: 4 }, { d: { e: 5 } }])).toEqual(['b', 'a', 'c', 'd.e'])
  })
})

describe('rowsToCsv', () => {
  it('writes a header plus one CRLF-separated record per row, no trailing newline', () => {
    const csv = rowsToCsv([{ id: 'r1', n: 1 }, { id: 'r2', n: 2 }])
    expect(csv).toBe('id,n\r\nr1,1\r\nr2,2')
  })

  it('honours an explicit column order and drops unlisted keys', () => {
    const csv = rowsToCsv([{ id: 'r1', n: 1, secret: 'x' }], ['n', 'id'])
    expect(csv).toBe('n,id\r\n1,r1')
  })

  it('fills missing cells with empty strings so columns never shift', () => {
    const csv = rowsToCsv([{ a: 1 }, { b: 2 }])
    expect(csv).toBe('a,b\r\n1,\r\n,2')
  })

  it('flattens nested data into dotted columns in the output', () => {
    const csv = rowsToCsv([{ id: 'r1', data: { price: 3, note: 'a,b' } }])
    expect(csv).toBe('id,data.price,data.note\r\nr1,3,"a,b"')
  })

  it('handles an empty set as a header-only document', () => {
    expect(rowsToCsv([], ['id'])).toBe('id')
    expect(rowsToCsv([])).toBe('')
  })
})
