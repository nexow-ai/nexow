// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { colAt, colOffsets, jumpTarget, parseTsv, toTsv } from '~/files/sheetView'
import { cellName, colIndex, colName, parseRangeName, quoteSheetName, sheetNameProblem } from '~/files/sheetAddress'

describe('clipboard TSV', () => {
  it('round-trips values with tabs, newlines and quotes', () => {
    const rows = [['a', 'b\tc'], ['line\nbreak', 'say "hi"'], ['', 'x']]
    expect(parseTsv(toTsv(rows))).toEqual(rows)
  })

  it('reads what spreadsheets copy', () => {
    expect(parseTsv('1\t2\r\n3\t4\r\n')).toEqual([['1', '2'], ['3', '4']])
    expect(parseTsv('only')).toEqual([['only']])
    expect(parseTsv('a\t\tc')).toEqual([['a', '', 'c']])
  })
})

describe('grid geometry', () => {
  it('finds the column under an x offset', () => {
    const offs = colOffsets(4, (c) => [10, 20, 0, 30][c]!)
    expect(Array.from(offs)).toEqual([0, 10, 30, 30, 60])
    expect(colAt(offs, 0)).toBe(0)
    expect(colAt(offs, 9.9)).toBe(0)
    expect(colAt(offs, 10)).toBe(1)
    expect(colAt(offs, 31)).toBe(3)
    expect(colAt(offs, 999)).toBe(3)
  })

  it('jumps like Ctrl+Arrow', () => {
    const filled = (i: number) => [false, true, true, true, false, false, true, false][i] ?? false
    expect(jumpTarget(filled, 1, 1, 7)).toBe(3)
    expect(jumpTarget(filled, 3, 1, 7)).toBe(6)
    expect(jumpTarget(filled, 6, 1, 7)).toBe(7)
    expect(jumpTarget(filled, 0, 1, 7)).toBe(1)
    expect(jumpTarget(filled, 6, -1, 7)).toBe(3)
    expect(jumpTarget(filled, 0, -1, 7)).toBe(0)
  })
})

describe('addresses', () => {
  it('converts columns and cells', () => {
    expect([colName(0), colName(25), colName(26), colName(16383)]).toEqual(['A', 'Z', 'AA', 'XFD'])
    expect([colIndex('a'), colIndex('XFD'), colIndex('XFE')]).toEqual([0, 16383, -1])
    expect(cellName(9, 27)).toBe('AB10')
    expect(parseRangeName('B5:A1')).toEqual({ r1: 0, c1: 0, r2: 4, c2: 1 })
  })

  it('quotes sheet names that need it and checks new ones', () => {
    expect(quoteSheetName('Data')).toBe('Data')
    expect(quoteSheetName('My Sheet')).toBe("'My Sheet'")
    expect(quoteSheetName("Bob's")).toBe("'Bob''s'")
    expect(quoteSheetName('A1')).toBe("'A1'")
    expect(quoteSheetName('2024')).toBe("'2024'")
    expect(sheetNameProblem(' ', [])).toBe('empty')
    expect(sheetNameProblem('a/b', [])).toBe('chars')
    expect(sheetNameProblem('x'.repeat(32), [])).toBe('tooLong')
    expect(sheetNameProblem('data', ['Data'])).toBe('taken')
    expect(sheetNameProblem('New', ['Data'])).toBeNull()
  })
})
