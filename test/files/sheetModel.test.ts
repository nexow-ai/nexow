// @vitest-environment node
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import {
  SHEET_READ_OPTS, SheetBook, cellEditText, cellText, parseInput, saveFormat, type SheetCell
} from '~/files/sheetModel'
import { parseCellName } from '~/files/sheetAddress'

/** A workbook built with SheetJS, written to bytes the way a user's file arrives. */
function sourceBytes(bookType: 'xlsx' | 'biff8' = 'xlsx'): ArrayBuffer {
  const data = XLSX.utils.aoa_to_sheet([
    ['Item', 'Qty', 'Price', 'Total'],
    ['Pens', 2, 1.5],
    ['Paper', 3, 4],
    ['Ink', 1, 10]
  ])
  data.D2 = { t: 'n', f: 'B2*C2', v: 3 }
  data.D3 = { t: 'n', f: 'B3*C3', v: 12 }
  data.D4 = { t: 'n', f: 'B4*C4', v: 10 }
  data.D5 = { t: 'n', f: 'SUM(D2:D4)', v: 25 }
  data.E1 = { t: 'b', v: true }
  data.E2 = { t: 'e', v: 0x07, f: '1/0' }
  data['!ref'] = 'A1:E5'
  data['!cols'] = [{ wch: 20 }, { wpx: 90 }]
  data['!merges'] = [{ s: { r: 6, c: 0 }, e: { r: 6, c: 2 } }]
  data.A7 = { t: 's', v: 'Notes' }
  data['!ref'] = 'A1:E7'
  const other = XLSX.utils.aoa_to_sheet([['Rate', 0.5], ['Big', 100]])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, data, 'Data')
  XLSX.utils.book_append_sheet(wb, other, 'My Sheet')
  return XLSX.write(wb, { type: 'array', bookType }) as ArrayBuffer
}

function load(bytes: ArrayBuffer, csv = false): SheetBook {
  return SheetBook.fromWorkbook(XLSX.read(bytes, SHEET_READ_OPTS), { format: XLSX.SSF.format, csv })
}

function save(book: SheetBook, ext = 'xlsx'): XLSX.WorkBook {
  const out = XLSX.write(book.toWorkbook(XLSX.utils), { type: 'array', bookType: saveFormat(ext).bookType, compression: true })
  return XLSX.read(out, { type: 'array', cellFormula: true, cellStyles: true })
}

function type(book: SheetBook, s: number, ref: string, text: string) {
  const at = parseCellName(ref)!
  const res = parseInput(text)
  if ('error' in res) throw new Error(res.error)
  book.setCells(s, [{ ...at, cell: res.cell }])
}

function at(book: SheetBook, s: number, ref: string): SheetCell | undefined {
  const a = parseCellName(ref)!
  return book.cell(s, a.r, a.c)
}

describe('SheetBook round trip', () => {
  it('loads sheets, values, formulas, widths and merges', () => {
    const book = load(sourceBytes())
    expect(book.sheets.map((s) => s.name)).toEqual(['Data', 'My Sheet'])
    expect(at(book, 0, 'D5')).toMatchObject({ f: 'SUM(D2:D4)', v: 25 })
    expect(book.text(0, 1, 2)).toBe('1.5')
    expect(book.text(0, 0, 4)).toBe('TRUE')
    expect(book.text(0, 1, 4)).toBe('#DIV/0!')
    expect(book.colWidth(0, 1)).toBe(90)
    expect(book.colWidth(0, 0)).toBeGreaterThan(100)
    expect(book.colWidth(0, 3)).toBe(64)
    expect(book.sheets[0]!.merges).toEqual([{ s: { r: 6, c: 0 }, e: { r: 6, c: 2 } }])
    expect(book.extent(0)).toEqual({ rows: 7, cols: 5 })
    expect(book.dirty).toBe(false)
  })

  it('edits cells, inserts a row, adds a sheet and writes it all back', () => {
    const book = load(sourceBytes())
    type(book, 0, 'B2', '10')
    expect(at(book, 0, 'D2')?.v).toBe(15)
    expect(at(book, 0, 'D5')?.v).toBe(37)

    // A new row 3: the formulas below it move down and the total's range grows.
    book.insertRows(0, 2, 1)
    expect(at(book, 0, 'D6')?.f).toBe('SUM(D2:D5)')
    expect(at(book, 0, 'D4')?.f).toBe('B4*C4')
    type(book, 0, 'A3', 'Clips')
    type(book, 0, 'B3', '4')
    type(book, 0, 'C3', '0.25')
    type(book, 0, 'D3', '=b3*c3')
    expect(at(book, 0, 'D6')?.v).toBe(38)
    expect(book.sheets[0]!.merges).toEqual([{ s: { r: 7, c: 0 }, e: { r: 7, c: 2 } }])

    const s = book.addSheet('Summary')
    type(book, s, 'A1', "=Data!D6*'My Sheet'!B1")
    expect(at(book, s, 'A1')?.v).toBe(19)
    book.renameSheet(1, 'Rates')
    expect(at(book, s, 'A1')?.f).toBe('Data!D6*Rates!B1')
    type(book, 1, 'B1', '2')
    expect(at(book, s, 'A1')?.v).toBe(76)
    book.setColWidth(0, 3, 120)
    expect(book.dirty).toBe(true)

    const wb = save(book)
    expect(wb.SheetNames).toEqual(['Data', 'Rates', 'Summary'])
    const data = wb.Sheets.Data!
    expect(data.D3).toMatchObject({ f: 'B3*C3', v: 1 })
    expect(data.D6).toMatchObject({ f: 'SUM(D2:D5)', v: 38 })
    expect(data.A3).toMatchObject({ t: 's', v: 'Clips' })
    expect(data.B2).toMatchObject({ t: 'n', v: 10 })
    expect(data.E1).toMatchObject({ t: 'b', v: true })
    expect(data.E2).toMatchObject({ t: 'e', f: '1/0' })
    expect(data['!merges']).toEqual([{ s: { r: 7, c: 0 }, e: { r: 7, c: 2 } }])
    expect(data['!cols']?.[1]?.wpx).toBe(90)
    expect(data['!cols']?.[3]?.wpx).toBe(120)
    expect(wb.Sheets.Summary!.A1).toMatchObject({ f: 'Data!D6*Rates!B1', v: 76 })
    expect(wb.Sheets.Rates!.B1).toMatchObject({ v: 2 })
  })

  it('deleting a row turns references to it into #REF!', () => {
    const book = load(sourceBytes())
    type(book, 0, 'F1', '=B3+1')
    book.deleteRows(0, 2, 1)
    expect(at(book, 0, 'F1')?.f).toBe('#REF!+1')
    expect(book.text(0, 0, 5)).toBe('#REF!')
    expect(at(book, 0, 'D4')).toMatchObject({ f: 'SUM(D2:D3)', v: 13 })
    const wb = save(book)
    expect(wb.Sheets.Data!.D4).toMatchObject({ f: 'SUM(D2:D3)', v: 13 })
  })

  it('deleting a sheet breaks the formulas that used it', () => {
    const book = load(sourceBytes())
    type(book, 0, 'F1', "='My Sheet'!B2")
    expect(at(book, 0, 'F1')?.v).toBe(100)
    book.deleteSheet(1)
    expect(book.sheets.map((s) => s.name)).toEqual(['Data'])
    expect(at(book, 0, 'F1')?.f).toBe('#REF!')
    expect(book.text(0, 0, 5)).toBe('#REF!')
    book.deleteSheet(0)
    expect(book.sheets).toHaveLength(1)
  })

  it('inserting and deleting columns shifts cells, widths and formulas', () => {
    const book = load(sourceBytes())
    book.insertCols(0, 1, 2)
    expect(at(book, 0, 'F2')?.f).toBe('D2*E2')
    expect(at(book, 0, 'D2')?.v).toBe(2)
    expect(book.colWidth(0, 3)).toBe(90)
    book.deleteCols(0, 0, 1)
    expect(at(book, 0, 'E2')?.f).toBe('C2*D2')
    expect(at(book, 0, 'A2')).toBeUndefined()
  })

  it('undo and redo every kind of change; undoing everything is clean again', () => {
    const book = load(sourceBytes())
    type(book, 0, 'B2', '10')
    book.insertRows(0, 0, 2)
    book.addSheet('Extra')
    book.setColWidth(0, 0, 200)
    expect(book.sheets).toHaveLength(3)
    book.undo()
    expect(book.colWidth(0, 0)).not.toBe(200)
    book.undo()
    expect(book.sheets).toHaveLength(2)
    book.undo()
    expect(at(book, 0, 'D2')?.v).toBe(15)
    book.undo()
    expect(at(book, 0, 'D2')?.v).toBe(3)
    expect(at(book, 0, 'D5')?.v).toBe(25)
    expect(book.dirty).toBe(false)
    expect(book.canUndo).toBe(false)
    book.redo()
    book.redo()
    expect(at(book, 0, 'D7')?.v).toBe(37)
    expect(book.dirty).toBe(true)
    type(book, 0, 'A1', 'x')
    expect(book.canRedo).toBe(false)
  })

  it('reset drops every change', () => {
    const book = load(sourceBytes())
    const initial = book.snapshot()
    type(book, 0, 'B2', '10')
    book.addSheet('Extra')
    book.reset(initial)
    expect(book.sheets).toHaveLength(2)
    expect(at(book, 0, 'D2')?.v).toBe(3)
    expect(book.dirty).toBe(false)
    type(book, 0, 'B2', '5')
    expect(at(book, 0, 'D2')?.v).toBe(7.5)
  })

  it('pastes TSV cells into a range and fills a selection with one value', () => {
    const book = load(sourceBytes())
    const g = book.paste(0, { r: 9, c: 0 }, [['1', '2'], ['=A10+B10', 'hi']])
    expect(g).toEqual({ r1: 9, c1: 0, r2: 10, c2: 1 })
    expect(at(book, 0, 'A11')?.v).toBe(3)
    expect(at(book, 0, 'B11')?.v).toBe('hi')
    book.paste(0, { r: 0, c: 6 }, [['7']], { r1: 0, c1: 6, r2: 2, c2: 7 })
    expect([at(book, 0, 'G1')?.v, at(book, 0, 'H3')?.v]).toEqual([7, 7])
    book.clearRange(0, { r1: 0, c1: 6, r2: 2, c2: 7 })
    expect(at(book, 0, 'G1')).toBeUndefined()
    book.undo()
    expect(at(book, 0, 'H3')?.v).toBe(7)
  })

  it('pastes over a selection and copies a block cut to the data', () => {
    const book = load(sourceBytes())
    // All of column F: one value fills only down to the data (7 rows).
    book.pasteInto(0, { r1: 0, c1: 5, r2: 1_048_575, c2: 5 }, [['x']])
    expect(book.extent(0)).toEqual({ rows: 7, cols: 6 })
    expect(at(book, 0, 'F7')?.v).toBe('x')
    const out = book.pasteInto(0, { r1: 8, c1: 0, r2: 8, c2: 0 }, [['a', 'b']])
    expect(out).toEqual({ r1: 8, c1: 0, r2: 8, c2: 1 })
    expect(book.blockText(0, { r1: 0, c1: 0, r2: 1_048_575, c2: 1 })).toHaveLength(9)
    expect(book.blockText(0, { r1: 1, c1: 1, r2: 2, c2: 3 })).toEqual([['2', '1.5', '3'], ['3', '4', '12']])
  })

  it('restructures around a selected block', () => {
    const book = load(sourceBytes())
    book.restructure(0, { r1: 1, c1: 0, r2: 2, c2: 3 }, 'rowsBelow')
    expect(at(book, 0, 'A6')?.v).toBe('Ink')
    expect(at(book, 0, 'D7')?.f).toBe('SUM(D2:D6)')
    book.restructure(0, { r1: 1, c1: 0, r2: 2, c2: 0 }, 'deleteCols')
    expect(at(book, 0, 'C2')?.f).toBe('A2*B2')
    book.restructure(0, { r1: 3, c1: 0, r2: 4, c2: 0 }, 'deleteRows')
    expect(at(book, 0, 'C5')?.f).toBe('SUM(C2:C4)')
  })

  it('reads .xls and saves it as .xlsx', () => {
    // SheetJS's BIFF8 writer keeps values, not formulas: type one after loading.
    const book = load(sourceBytes('biff8'))
    expect(book.sheets.map((s) => s.name)).toEqual(['Data', 'My Sheet'])
    expect(at(book, 0, 'C2')?.v).toBe(1.5)
    type(book, 0, 'D2', '=B2*C2')
    type(book, 0, 'B2', '4')
    expect(saveFormat('xls')).toMatchObject({ bookType: 'xlsx', ext: 'xlsx' })
    const wb = save(book, 'xls')
    expect(wb.Sheets.Data!.D2).toMatchObject({ v: 6, f: 'B2*C2' })
  })

  it('computes CSV formulas on load and writes the first sheet as CSV', () => {
    const csv = new TextEncoder().encode('a,b,sum\n1,2,=A2+B2\n3,4,=SUM(A3:B3)\n')
    const book = load(csv.buffer as ArrayBuffer, true)
    expect(at(book, 0, 'C2')?.v).toBe(3)
    expect(book.text(0, 2, 2)).toBe('7')
    type(book, 0, 'A2', '10')
    book.addSheet('Dropped')
    const out = XLSX.write(book.toWorkbook(XLSX.utils), { type: 'string', bookType: 'csv' }) as string
    expect(out.trim().split('\n')).toEqual(['a,b,sum', '10,2,12', '3,4,7'])
  })

  it('keeps dates as dates', () => {
    const ws = XLSX.utils.aoa_to_sheet([[new Date(Date.UTC(2024, 0, 31))]], { cellDates: true, UTC: true })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'D')
    const book = load(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer)
    type(book, 0, 'B1', '=A1+1')
    expect(at(book, 0, 'B1')?.v).toBe(45323)
    expect(cellEditText(at(book, 0, 'A1'))).toBe('2024-01-31')
    const back = XLSX.read(XLSX.write(book.toWorkbook(XLSX.utils), { type: 'array', bookType: 'xlsx' }), { type: 'array', cellDates: true, UTC: true } as XLSX.ParsingOptions)
    expect((back.Sheets.D!.A1!.v as Date).toISOString().slice(0, 10)).toBe('2024-01-31')
  })
})

describe('cell input and display', () => {
  it('reads what is typed', () => {
    expect(parseInput('')).toEqual({ cell: undefined })
    expect(parseInput('42')).toEqual({ cell: { t: 'n', v: 42 } })
    expect(parseInput('1,234.5')).toEqual({ cell: { t: 'n', v: 1234.5 } })
    expect(parseInput('12%')).toEqual({ cell: { t: 'n', v: 0.12, z: '0%' } })
    expect(parseInput('true')).toEqual({ cell: { t: 'b', v: true } })
    expect(parseInput("'42")).toEqual({ cell: { t: 's', v: '42' } })
    expect(parseInput('hello')).toEqual({ cell: { t: 's', v: 'hello' } })
    expect(parseInput('2024-01-31')).toEqual({ cell: { t: 'n', v: 45322, z: 'yyyy-mm-dd' } })
    expect(parseInput('=sum(a1:a2)')).toEqual({ cell: { t: 'n', f: 'SUM(A1:A2)', typed: true } })
    expect(parseInput('=SUM(')).toHaveProperty('error')
    expect(parseInput('=')).toEqual({ cell: { t: 's', v: '=' } })
  })

  it('shows cells and gives the editor their text', () => {
    const fmt = XLSX.SSF.format
    expect(cellText({ t: 'n', v: 0.125, z: '0.0%' }, fmt)).toBe('12.5%')
    expect(cellText({ t: 'n', v: 45322, z: 'yyyy-mm-dd' }, fmt)).toBe('2024-01-31')
    expect(cellText({ t: 'n', v: 1 / 3 })).toBe('0.3333333333')
    expect(cellText({ t: 'n', v: 5, w: '$5.00' })).toBe('$5.00')
    expect(cellEditText({ t: 'n', v: 0.125, z: '0.0%' })).toBe('12.5%')
    expect(cellEditText({ t: 's', v: '42' })).toBe("'42")
    expect(cellEditText({ t: 's', v: 'plain' })).toBe('plain')
    expect(cellEditText({ t: 'n', v: 3, f: 'A1+A2' })).toBe('=A1+A2')
  })
})
