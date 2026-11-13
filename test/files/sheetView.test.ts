// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { cellBox, colAt, colOffsets, gridKeyAction, gridWindow, jumpTarget, parseTsv, scrollToShow, spillText, toTsv } from '~/files/sheetView'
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

describe('virtualization', () => {
  const offs = colOffsets(100, () => 64)

  it('renders whole blocks of rows around the view, with a margin', () => {
    const at = (top: number) => gridWindow({ top, left: 0, width: 640, height: 480 }, 24, offs, 100_000)
    expect(at(0)).toEqual({ r0: 0, r1: 44, c0: 0, c1: 12 })
    // Scrolling within a block of 8 rows keeps the same window.
    expect(at(24 * 100)).toEqual(at(24 * 100 + 24 * 3))
    expect(at(24 * 100).r0).toBe(88)
    expect(gridWindow({ top: 0, left: 64 * 50, width: 640, height: 480 }, 24, offs, 10).c0).toBe(48)
    expect(gridWindow({ top: 0, left: 0, width: 640, height: 480 }, 24, offs, 10).r1).toBe(9)
  })

  it('lets long text run over empty neighbours only', () => {
    const run = (text: string, align: 'left' | 'right' = 'left') => ({ text, align, w: 64, spill: 0 })
    const cells = [run('a long title that needs room'), run(''), run(''), run('x'), run('short'), run('another long label here', 'right'), run('')]
    spillText(cells)
    expect(cells.map((c) => c.spill)).toEqual([192, 0, 0, 0, 0, 0, 0])
  })

  it('places boxes and scrolls them into view', () => {
    expect(cellBox(offs, 24, 50, 2, 1, 3, 2)).toEqual({ left: '64px', top: '48px', width: '128px', height: '48px' })
    expect(cellBox(offs, 24, 50, 0, 0, 1_000_000, 0).height).toBe('1200px')
    const view = { top: 0, left: 0, width: 400, height: 300 }
    const inset = { top: 22, left: 40 }
    expect(scrollToShow(view, { x: 0, y: 24 * 20, w: 64, h: 24 }, inset)).toEqual({ top: 24 * 21 - 278, left: 0 })
    expect(scrollToShow({ ...view, top: 500 }, { x: 0, y: 48, w: 64, h: 24 }, inset)).toEqual({ top: 48, left: 0 })
    expect(scrollToShow(view, { x: 640, y: 0, w: 64, h: 24 }, inset)).toEqual({ top: 0, left: 704 - 360 })
  })
})

describe('grid keys', () => {
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods })

  it('navigates in both modes', () => {
    expect(gridKeyAction(key('ArrowDown'), false, 20)).toEqual({ kind: 'move', dr: 1, dc: 0, extend: false, jump: false })
    expect(gridKeyAction(key('ArrowLeft', { shiftKey: true, metaKey: true }), false, 20)).toEqual({ kind: 'move', dr: 0, dc: -1, extend: true, jump: true })
    expect(gridKeyAction(key('Tab', { shiftKey: true }), false, 20)).toEqual({ kind: 'move', dr: 0, dc: -1, extend: false, jump: false })
    expect(gridKeyAction(key('PageDown'), false, 20)).toMatchObject({ kind: 'move', dr: 20 })
    expect(gridKeyAction(key('Home', { ctrlKey: true }), false, 20)).toEqual({ kind: 'home', top: true, extend: false })
    expect(gridKeyAction(key('a', { ctrlKey: true }), false, 20)).toEqual({ kind: 'selectAll' })
  })

  it('edits only in edit mode', () => {
    expect(gridKeyAction(key('x'), false, 20)).toBeNull()
    expect(gridKeyAction(key('Delete'), false, 20)).toBeNull()
    expect(gridKeyAction(key('x'), true, 20)).toEqual({ kind: 'edit', text: 'x' })
    expect(gridKeyAction(key('F2'), true, 20)).toEqual({ kind: 'edit', text: null })
    expect(gridKeyAction(key('Backspace'), true, 20)).toEqual({ kind: 'clear' })
    expect(gridKeyAction(key('z', { metaKey: true }), true, 20)).toEqual({ kind: 'undo' })
    expect(gridKeyAction(key('Z', { ctrlKey: true, shiftKey: true }), true, 20)).toEqual({ kind: 'redo' })
    expect(gridKeyAction(key('y', { ctrlKey: true }), true, 20)).toEqual({ kind: 'redo' })
    expect(gridKeyAction(key('c', { ctrlKey: true }), true, 20)).toBeNull()
    expect(gridKeyAction(key('Escape'), true, 20)).toEqual({ kind: 'collapse' })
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
