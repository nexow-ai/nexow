// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  FormulaSyntaxError, dropSheetFromFormula, evaluateFormula, normalizeFormula, parseFormula,
  renameSheetInFormula, shiftFormula
} from '~/files/sheetFormula'
import { parseCellName } from '~/files/sheetAddress'
import { ERR, SheetError, formatGeneral, type EvalContext, type Scalar } from '~/files/sheetValues'
import { SheetBook, parseInput, type Sheet, type SheetCell } from '~/files/sheetModel'

type Grid = Record<string, Scalar>

/** An evaluation context over literal cells: `{ Sheet1: { A1: 1 } }`. */
function ctxOf(sheets: Record<string, Grid>, now = new Date(2024, 0, 31, 15, 30)): EvalContext {
  const names = Object.keys(sheets)
  const parsed = names.map((n) => {
    const cells = new Map<string, Scalar>()
    let rows = 0
    let cols = 0
    for (const [ref, v] of Object.entries(sheets[n]!)) {
      const at = parseCellName(ref)!
      cells.set(`${at.r}:${at.c}`, v)
      rows = Math.max(rows, at.r + 1)
      cols = Math.max(cols, at.c + 1)
    }
    return { cells, rows, cols }
  })
  return {
    sheetIndex: (name) => names.findIndex((n) => n.toLowerCase() === name.toLowerCase()),
    cell: (s, r, c) => parsed[s]?.cells.get(`${r}:${c}`) ?? null,
    extent: (s) => ({ rows: parsed[s]?.rows ?? 0, cols: parsed[s]?.cols ?? 0 }),
    now: () => now
  }
}

function calc(formula: string, cells: Grid = {}, opts: { at?: string, more?: Record<string, Grid>, typed?: boolean } = {}): Scalar {
  const ctx = ctxOf({ Sheet1: cells, ...opts.more })
  const at = parseCellName(opts.at ?? 'Z100')!
  return evaluateFormula(parseFormula(formula), { ctx, sheet: 0, r: at.r, c: at.c, typed: opts.typed ?? true })
}

describe('parser and operators', () => {
  it.each([
    ['1+2*3', 7],
    ['(1+2)*3', 9],
    ['-2^2', 4],
    ['2^3^2', 64],
    ['2^-1', 0.5],
    ['2*-3', -6],
    ['10/4', 2.5],
    ['50%', 0.5],
    ['-50%*2', -1],
    ['1+2&3', '33'],
    ['"a"&1+1', 'a2'],
    ['1+1=2', true],
    ['1<2=TRUE', true],
    ['3>2>1', true],
    ['"3"+1', 4],
    ['TRUE+1', 2],
    ['+5', 5],
    ['1e3+.5', 1000.5],
    ['"He said ""hi"""', 'He said "hi"'],
    ['  1 +  2 ', 3]
  ])('%s', (f, expected) => {
    expect(calc(f)).toEqual(expected)
  })

  it('compares like Excel: case-insensitive text, numbers < text < logicals, blanks match either', () => {
    expect(calc('"abc"="ABC"')).toBe(true)
    expect(calc('"a"<"b"')).toBe(true)
    expect(calc('1<"a"')).toBe(true)
    expect(calc('"z"<TRUE')).toBe(true)
    expect(calc('A1=0')).toBe(true)
    expect(calc('A1=""')).toBe(true)
    expect(calc('A1<>"x"')).toBe(true)
  })

  it('propagates errors, left operand first', () => {
    expect(calc('1/0')).toBe(ERR.DIV0)
    expect(calc('"x"+1')).toBe(ERR.VALUE)
    expect(calc('#N/A+1')).toBe(ERR.NA)
    expect(calc('#REF!')).toBe(ERR.REF)
    expect(calc('1/0+#N/A')).toBe(ERR.DIV0)
    expect(calc('0^0')).toBe(ERR.NUM)
    expect(calc('(-8)^(1/3)')).toBe(ERR.NUM)
  })

  it('rejects malformed formulas', () => {
    for (const bad of ['1+', 'SUM(1,2', '"abc', '{1,2}', '(1', '1)', 'A1:', "'Sheet!A1", '']) {
      expect(() => parseFormula(bad), bad).toThrow(FormulaSyntaxError)
    }
  })

  it('tells functions from references (LOG10 is a column name)', () => {
    const node = parseFormula('LOG10(1)')
    expect(node).toMatchObject({ t: 'call', name: 'LOG10' })
    expect(parseFormula('ABC123')).toMatchObject({ t: 'ref', ref: { r1: 122, c1: 730 } })
    expect(parseFormula('_xlfn.CONCAT("a","b")')).toMatchObject({ t: 'call', name: '_xlfn.CONCAT' })
    expect(calc('_xlfn.CONCAT("a","b")')).toBe('ab')
  })

  it('a blank result reads 0, an empty string stays empty', () => {
    expect(calc('A1')).toBe(0)
    expect(calc('A1', { A1: '' })).toBe('')
    expect(calc('A1&""')).toBe('')
  })

  it('writes numbers into text like General', () => {
    expect(calc('1/3&""')).toBe('0.333333333333333')
    expect(calc('0.1+0.2&""')).toBe('0.3')
    expect(formatGeneral(1e21)).toBe('1E+21')
    expect(formatGeneral(-1.5e-12)).toBe('-1.5E-12')
    expect(formatGeneral(1e-7)).toBe('0.0000001')
    expect(formatGeneral(123456789012)).toBe('123456789012')
  })
})

describe('references', () => {
  const cells = { A1: 1, A2: 2, A3: 3, B1: 10, B2: 20, B3: 'x' }

  it('reads relative, absolute and mixed references', () => {
    expect(calc('A1+$A$2+A$3+$B1', cells)).toBe(16)
    expect(calc('a1+b2', cells)).toBe(21)
  })

  it('reads ranges, whole columns and whole rows', () => {
    expect(calc('SUM(A1:B3)', cells)).toBe(36)
    expect(calc('SUM(B3:A1)', cells)).toBe(36)
    expect(calc('SUM(A:A)', cells)).toBe(6)
    expect(calc('SUM($A:$B)', cells)).toBe(36)
    expect(calc('SUM(1:1)', cells)).toBe(11)
    expect(calc('SUM(2:3)', cells)).toBe(25)
  })

  it('reads other sheets, quoted or not, in any case', () => {
    const more = { 'Sheet2': { A1: 5 }, 'My Sheet': { A1: 1, B2: 2 }, "It's": { C3: 7 } }
    expect(calc('Sheet2!A1*2', {}, { more })).toBe(10)
    expect(calc('sheet2!A1', {}, { more })).toBe(5)
    expect(calc("SUM('My Sheet'!A1:B2)", {}, { more })).toBe(3)
    expect(calc("'It''s'!C3", {}, { more })).toBe(7)
    expect(calc('Nope!A1', {}, { more })).toBe(ERR.REF)
  })

  it('a column or row range in a single-value spot meets the formula row/column', () => {
    expect(calc('A1:A3*10', cells, { at: 'C2' })).toBe(20)
    expect(calc('A1:B1+0', cells, { at: 'B5' })).toBe(10)
    expect(calc('A1:B3+0', cells, { at: 'C2' })).toBe(ERR.VALUE)
  })
})

describe('functions', () => {
  const nums = { A1: 1, A2: 2, A3: 3, A4: 'text', A5: true, A6: null, B1: -4.5 }

  it('SUM / AVERAGE / MIN / MAX skip text and logicals in ranges but coerce arguments', () => {
    expect(calc('SUM(A1:A6)', nums)).toBe(6)
    expect(calc('SUM(A1:A3,"4",TRUE)', nums)).toBe(11)
    expect(calc('SUM("x")')).toBe(ERR.VALUE)
    expect(calc('SUM(A1,1/0)', nums)).toBe(ERR.DIV0)
    expect(calc('SUM(C1:C9)')).toBe(0)
    expect(calc('AVERAGE(A1:A6)', nums)).toBe(2)
    expect(calc('AVERAGE(C1:C3)')).toBe(ERR.DIV0)
    expect(calc('MIN(A1:A6,B1)', nums)).toBe(-4.5)
    expect(calc('MAX(A1:A6)', nums)).toBe(3)
    expect(calc('MAX(C1:C3)')).toBe(0)
  })

  it('COUNT counts numbers; COUNTA counts anything not blank', () => {
    expect(calc('COUNT(A1:A6)', nums)).toBe(3)
    expect(calc('COUNT(1,"2","x",TRUE,1/0)')).toBe(3)
    expect(calc('COUNTA(A1:A6)', { ...nums, A6: '' })).toBe(6)
    expect(calc('COUNTA(A1:A7)', nums)).toBe(5)
    expect(calc('COUNTA(1/0,"x")')).toBe(2)
  })

  it('IF evaluates only the branch it returns', () => {
    expect(calc('IF(1>0,"yes","no")')).toBe('yes')
    expect(calc('IF(0,"yes","no")')).toBe('no')
    expect(calc('IF(FALSE,1)')).toBe(false)
    expect(calc('IF(TRUE,,1)')).toBe(0)
    expect(calc('IF(TRUE,1,1/0)')).toBe(1)
    expect(calc('IF("x",1,2)')).toBe(ERR.VALUE)
    expect(calc('IF(1/0,1,2)')).toBe(ERR.DIV0)
    expect(calc('IF(A1,"set","blank")')).toBe('blank')
  })

  it('IFERROR / IFNA', () => {
    expect(calc('IFERROR(1/0,"oops")')).toBe('oops')
    expect(calc('IFERROR(5,"oops")')).toBe(5)
    expect(calc('IFERROR(#N/A,)')).toBe(0)
    expect(calc('IFNA(#N/A,1)')).toBe(1)
    expect(calc('IFNA(1/0,1)')).toBe(ERR.DIV0)
  })

  it('AND / OR / NOT', () => {
    expect(calc('AND(TRUE,1,"TRUE")')).toBe(true)
    expect(calc('AND(TRUE,0)')).toBe(false)
    expect(calc('OR(FALSE,0,1)')).toBe(true)
    expect(calc('OR(A1:A3)', { A1: false, A2: 'x', A3: 0 })).toBe(false)
    expect(calc('AND(A1:A3)', { A1: 'x' })).toBe(ERR.VALUE)
    expect(calc('AND("maybe")')).toBe(ERR.VALUE)
    expect(calc('NOT(0)')).toBe(true)
    expect(calc('NOT("x")')).toBe(ERR.VALUE)
  })

  it('ROUND / ROUNDUP / ROUNDDOWN round away from / toward zero, with negative digits', () => {
    expect(calc('ROUND(2.5,0)')).toBe(3)
    expect(calc('ROUND(-2.5,0)')).toBe(-3)
    expect(calc('ROUND(1.005,2)')).toBe(1.01)
    expect(calc('ROUND(1234.5678,-2)')).toBe(1200)
    expect(calc('ROUND(1.25,1)')).toBe(1.3)
    expect(calc('ROUNDUP(3.2,0)')).toBe(4)
    expect(calc('ROUNDUP(-3.2,0)')).toBe(-4)
    expect(calc('ROUNDUP(0.1+0.2,1)')).toBe(0.3)
    expect(calc('ROUNDDOWN(-3.7,0)')).toBe(-3)
    expect(calc('ROUNDDOWN(3.789,2)')).toBe(3.78)
    expect(calc('ROUND("x",1)')).toBe(ERR.VALUE)
  })

  it('ABS / SQRT / POWER / MOD / INT', () => {
    expect(calc('ABS(-3)')).toBe(3)
    expect(calc('SQRT(16)')).toBe(4)
    expect(calc('SQRT(-1)')).toBe(ERR.NUM)
    expect(calc('POWER(2,10)')).toBe(1024)
    expect(calc('POWER(0,-1)')).toBe(ERR.DIV0)
    expect(calc('MOD(10,3)')).toBe(1)
    expect(calc('MOD(-3,2)')).toBe(1)
    expect(calc('MOD(3,-2)')).toBe(-1)
    expect(calc('MOD(1,0)')).toBe(ERR.DIV0)
    expect(calc('INT(-1.5)')).toBe(-2)
    expect(calc('INT(1.9)')).toBe(1)
  })

  it('text functions', () => {
    expect(calc('CONCAT(A1:B1,"-",1)', { A1: 'a', B1: 2 })).toBe('a2-1')
    expect(calc('CONCATENATE("a",TRUE,1.5)')).toBe('aTRUE1.5')
    expect(calc('CONCAT("a",1/0)')).toBe(ERR.DIV0)
    expect(calc('LEN("hello")')).toBe(5)
    expect(calc('LEN(A1)')).toBe(0)
    expect(calc('UPPER("abc")')).toBe('ABC')
    expect(calc('LOWER("ÀBC")')).toBe('àbc')
    expect(calc('TRIM("  a   b  ")')).toBe('a b')
    expect(calc('LEFT("hello",2)')).toBe('he')
    expect(calc('LEFT("hello")')).toBe('h')
    expect(calc('LEFT("hi",9)')).toBe('hi')
    expect(calc('LEFT("hi",-1)')).toBe(ERR.VALUE)
    expect(calc('RIGHT("hello",3)')).toBe('llo')
    expect(calc('RIGHT("hello",0)')).toBe('')
    expect(calc('MID("hello",2,3)')).toBe('ell')
    expect(calc('MID("hello",9,3)')).toBe('')
    expect(calc('MID("hello",0,1)')).toBe(ERR.VALUE)
  })

  it('TODAY / NOW are serial dates in local time', () => {
    // 2024-01-31 is serial 45322.
    expect(calc('TODAY()')).toBe(45322)
    expect(calc('NOW()')).toBeCloseTo(45322 + 15.5 / 24, 8)
    expect(calc('TODAY(1)')).toBe(ERR.VALUE)
  })

  it('SUMIF / COUNTIF / AVERAGEIF with operators, wildcards and blanks', () => {
    const g = { A1: 'apple', A2: 'banana', A3: 'Apricot', A4: null, A5: 'apple', B1: 1, B2: 2, B3: 3, B4: 4, B5: 5, C1: 5, C2: '5', C3: 10, C4: -1 }
    expect(calc('SUMIF(A1:A5,"apple",B1:B5)', g)).toBe(6)
    expect(calc('SUMIF(A1:A5,"ap*",B1:B5)', g)).toBe(9)
    expect(calc('SUMIF(A1:A5,"<>apple",B1:B5)', g)).toBe(9)
    expect(calc('SUMIF(A1:A5,"",B1:B5)', g)).toBe(4)
    expect(calc('SUMIF(C1:C4,">4")', g)).toBe(15)
    expect(calc('SUMIF(B1:B5,">=2",C1)', g)).toBe(9)
    expect(calc('COUNTIF(A1:A5,"?pple")', g)).toBe(2)
    expect(calc('COUNTIF(C1:C4,5)', g)).toBe(2)
    expect(calc('COUNTIF(C1:C4,"<0")', g)).toBe(1)
    expect(calc('COUNTIF(A1:A5,"<>")', g)).toBe(4)
    expect(calc('COUNTIF(A1:A5,"~*")', { A1: '*', A2: 'x' })).toBe(1)
    expect(calc('AVERAGEIF(B1:B5,">2")', g)).toBe(4)
    expect(calc('AVERAGEIF(A1:A5,"apple",B1:B5)', g)).toBe(3)
    expect(calc('AVERAGEIF(B1:B5,">99")', g)).toBe(ERR.DIV0)
    expect(calc('SUMIF(5,">1")')).toBe(ERR.VALUE)
  })

  it('VLOOKUP exact and approximate', () => {
    const t = { A1: 1, B1: 'one', A2: 3, B2: 'three', A3: 5, B3: 'five', D1: 'Apple', E1: 10, D2: 'Banana', E2: 20 }
    expect(calc('VLOOKUP(3,A1:B3,2,FALSE)', t)).toBe('three')
    expect(calc('VLOOKUP(4,A1:B3,2,FALSE)', t)).toBe(ERR.NA)
    expect(calc('VLOOKUP(4,A1:B3,2,TRUE)', t)).toBe('three')
    expect(calc('VLOOKUP(4,A1:B3,2)', t)).toBe('three')
    expect(calc('VLOOKUP(99,A1:B3,2)', t)).toBe('five')
    expect(calc('VLOOKUP(0,A1:B3,2)', t)).toBe(ERR.NA)
    expect(calc('VLOOKUP("banana",D1:E2,2,FALSE)', t)).toBe(20)
    expect(calc('VLOOKUP("b*",D1:E2,2,FALSE)', t)).toBe(20)
    expect(calc('VLOOKUP(1,A1:B3,3,FALSE)', t)).toBe(ERR.REF)
    expect(calc('VLOOKUP(1,A1:B3,0,FALSE)', t)).toBe(ERR.VALUE)
    expect(calc('VLOOKUP("3",A1:B3,2,FALSE)', t)).toBe(ERR.NA)
    expect(calc('VLOOKUP(1/0,A1:B3,2)', t)).toBe(ERR.DIV0)
    expect(calc('VLOOKUP(3,A:B,2,FALSE)', t)).toBe('three')
  })

  it('INDEX returns a reference into the range', () => {
    const t = { A1: 1, B1: 2, A2: 3, B2: 4, A3: 5, B3: 6 }
    expect(calc('INDEX(A1:B3,2,2)', t)).toBe(4)
    expect(calc('INDEX(A1:A3,3)', t)).toBe(5)
    expect(calc('INDEX(A1:B1,2)', t)).toBe(2)
    expect(calc('SUM(INDEX(A1:B3,0,2))', t)).toBe(12)
    expect(calc('SUM(INDEX(A1:B3,2,0))', t)).toBe(7)
    expect(calc('INDEX(A1:B3,4,1)', t)).toBe(ERR.REF)
    expect(calc('INDEX(A1:B3,1,3)', t)).toBe(ERR.REF)
    expect(calc('INDEX(A:A,3)', t)).toBe(5)
  })

  it('MATCH exact, ascending and descending', () => {
    const t = { A1: 10, A2: 20, A3: 30, B1: 30, B2: 20, B3: 10, C1: 'x', D1: 'y', E1: 'z' }
    expect(calc('MATCH(20,A1:A3,0)', t)).toBe(2)
    expect(calc('MATCH(25,A1:A3,0)', t)).toBe(ERR.NA)
    expect(calc('MATCH(25,A1:A3,1)', t)).toBe(2)
    expect(calc('MATCH(25,A1:A3)', t)).toBe(2)
    expect(calc('MATCH(5,A1:A3,1)', t)).toBe(ERR.NA)
    expect(calc('MATCH(25,B1:B3,-1)', t)).toBe(1)
    expect(calc('MATCH(15,B1:B3,-1)', t)).toBe(2)
    expect(calc('MATCH("Y",C1:E1,0)', t)).toBe(2)
    expect(calc('MATCH(1,A1:B3,0)', t)).toBe(ERR.NA)
  })

  it('INDEX + MATCH together', () => {
    const t = { A1: 'a', A2: 'b', A3: 'c', B1: 1, B2: 2, B3: 3 }
    expect(calc('INDEX(B1:B3,MATCH("c",A1:A3,0))', t)).toBe(3)
  })

  it('wrong argument counts are #VALUE!; unknown functions #NAME? when typed', () => {
    expect(calc('ABS(1,2)')).toBe(ERR.VALUE)
    expect(calc('MID("a",1)')).toBe(ERR.VALUE)
    expect(calc('NOPE(1)')).toBe(ERR.NAME)
    expect(calc('foo+1')).toBe(ERR.NAME)
    expect(calc('IFERROR(NOPE(1),2)')).toBe(2)
    expect(() => calc('NOPE(1)', {}, { typed: false })).toThrow(/NOPE/)
  })
})

describe('normalizeFormula', () => {
  it('spells functions, references and logicals the way Excel stores them', () => {
    expect(normalizeFormula('sum(a1:b$2) + if(true, $c3, "x")')).toBe('SUM(A1:B$2) + IF(TRUE, $C3, "x")')
    expect(normalizeFormula("'my sheet'!a1")).toBe("'my sheet'!A1")
    expect(() => normalizeFormula('sum(')).toThrow(FormulaSyntaxError)
  })
})

describe('reference shifting', () => {
  const rowIns = (at: number, count = 1, sheet = 'Sheet1') => ({ sheet, axis: 'row' as const, at, count })
  const colIns = (at: number, count = 1, sheet = 'Sheet1') => ({ sheet, axis: 'col' as const, at, count })
  const shift = (f: string, edit: Parameters<typeof shiftFormula>[2], own = 'Sheet1') => shiftFormula(f, own, edit).text

  it('inserting rows moves references at or below the insert', () => {
    expect(shift('A5', rowIns(4))).toBe('A6')
    expect(shift('A4', rowIns(4))).toBe('A4')
    expect(shift('$A$5+A$5+$A5', rowIns(4))).toBe('$A$6+A$6+$A6')
    expect(shift('A5', rowIns(0, 3))).toBe('A8')
  })

  it('inserting inside a range grows it; at its top, moves it', () => {
    expect(shift('SUM(A1:A10)', rowIns(4))).toBe('SUM(A1:A11)')
    expect(shift('SUM(A5:A10)', rowIns(4))).toBe('SUM(A6:A11)')
    expect(shift('SUM(A1:A10)', rowIns(10))).toBe('SUM(A1:A10)')
  })

  it('deleting rows: a deleted cell is #REF!, ranges shrink, refs below move up', () => {
    expect(shift('A5*2', { ...rowIns(4), count: -1 })).toBe('#REF!*2')
    expect(shift('A6', { ...rowIns(4), count: -1 })).toBe('A5')
    expect(shift('SUM(A1:A10)', { ...rowIns(2), count: -2 })).toBe('SUM(A1:A8)')
    expect(shift('SUM(A3:A4)', { ...rowIns(2), count: -2 })).toBe('SUM(#REF!)')
    expect(shift('SUM(A2:A4)', { ...rowIns(2), count: -5 })).toBe('SUM(A2:A2)')
    expect(shift('SUM(A4:A9)', { ...rowIns(2), count: -3 })).toBe('SUM(A3:A6)')
  })

  it('columns shift the same way; whole columns and rows follow their axis', () => {
    expect(shift('B1+A1', colIns(1))).toBe('C1+A1')
    expect(shift('SUM(A:C)', colIns(1))).toBe('SUM(A:D)')
    expect(shift('SUM(A:C)', rowIns(1))).toBe('SUM(A:C)')
    expect(shiftFormula('SUM(A:C)', 'Sheet1', rowIns(1)).touched).toBe(true)
    expect(shift('SUM(2:4)', rowIns(0))).toBe('SUM(3:5)')
    expect(shift('B1', { ...colIns(1), count: -1 })).toBe('#REF!')
  })

  it('only references to the edited sheet move', () => {
    expect(shift('A5+Sheet2!A5', rowIns(0))).toBe('A6+Sheet2!A5')
    expect(shift('A5+Sheet2!A5', rowIns(0, 1, 'Sheet2'))).toBe('A5+Sheet2!A6')
    expect(shift("'My Sheet'!B2:C3", rowIns(0, 1, 'my sheet'), 'Other')).toBe("'My Sheet'!B3:C4")
    expect(shiftFormula('A1+1', 'Sheet1', rowIns(5)).touched).toBe(false)
  })

  it('only a resized or cut reference can change the value', () => {
    expect(shiftFormula('A9*2', 'Sheet1', rowIns(5))).toEqual({ text: 'A10*2', touched: false })
    expect(shiftFormula('SUM(A6:A9)', 'Sheet1', rowIns(5))).toEqual({ text: 'SUM(A7:A10)', touched: false })
    expect(shiftFormula('SUM(A1:A9)', 'Sheet1', rowIns(5))).toEqual({ text: 'SUM(A1:A10)', touched: true })
    expect(shiftFormula('A6', 'Sheet1', { ...rowIns(5), count: -1 })).toEqual({ text: '#REF!', touched: true })
    expect(shiftFormula('A9', 'Sheet1', { ...rowIns(5), count: -1 })).toEqual({ text: 'A8', touched: false })
  })

  it('keeps the rest of the formula as written', () => {
    expect(shift('SUM( A1 , 2 ) + "A1"', rowIns(0))).toBe('SUM( A2 , 2 ) + "A1"')
  })

  it('renames and drops sheets in references', () => {
    expect(renameSheetInFormula("Sheet1!A1+'Old Name'!B2", 'old name', 'New')).toBe('Sheet1!A1+New!B2')
    expect(renameSheetInFormula('Data!A1:B2', 'Data', 'My Data')).toBe("'My Data'!A1:B2")
    expect(dropSheetFromFormula('Data!A1+A1', 'data')).toBe('#REF!+A1')
  })
})

describe('recalculation', () => {
  function book(sheets: Record<string, Record<string, SheetCell>> = { Sheet1: {} }): SheetBook {
    const list: Sheet[] = Object.entries(sheets).map(([name, cells], i) => {
      const rows: SheetCell[][] = []
      for (const [ref, cell] of Object.entries(cells)) {
        const at = parseCellName(ref)!
        ;(rows[at.r] ??= [])[at.c] = cell
      }
      return { ...SheetBook.emptySheet(i + 1, name), rows }
    })
    return new SheetBook(list)
  }
  function type(b: SheetBook, ref: string, text: string, s = 0) {
    const at = parseCellName(ref)!
    const res = parseInput(text)
    if ('error' in res) throw new Error(res.error)
    b.setCells(s, [{ ...at, cell: res.cell }])
  }
  function val(b: SheetBook, ref: string, s = 0): Scalar {
    const at = parseCellName(ref)!
    const cell = b.cell(s, at.r, at.c)
    if (!cell) return null
    if (cell.t === 'e') return SheetError.of(cell.w as never)
    return cell.v as Scalar
  }

  it('recomputes dependents in order, through ranges and other sheets', () => {
    const b = book({ Sheet1: {}, Sheet2: {} })
    type(b, 'A1', '1')
    type(b, 'A2', '=A1*2')
    type(b, 'A3', '=A2+A1')
    type(b, 'B1', '=SUM(A1:A3)')
    type(b, 'A1', '=Sheet1!B1/2', 1)
    expect([val(b, 'A2'), val(b, 'A3'), val(b, 'B1'), val(b, 'A1', 1)]).toEqual([2, 3, 6, 3])
    type(b, 'A1', '10')
    expect([val(b, 'A2'), val(b, 'A3'), val(b, 'B1'), val(b, 'A1', 1)]).toEqual([20, 30, 60, 30])
  })

  it('recomputes whole-column formulas when a far cell changes', () => {
    const b = book()
    type(b, 'B1', '=SUM(A:A)')
    type(b, 'A500', '7')
    expect(val(b, 'B1')).toBe(7)
  })

  it('marks cycles #CIRC! and still computes what reads them', () => {
    const b = book()
    type(b, 'A1', '=B1+1')
    type(b, 'B1', '=A1+1')
    type(b, 'C1', '=A1*2')
    type(b, 'D1', '=IFERROR(B1,"loop")')
    expect([val(b, 'A1'), val(b, 'B1'), val(b, 'C1'), val(b, 'D1')]).toEqual([ERR.CIRC, ERR.CIRC, ERR.CIRC, 'loop'])
    type(b, 'B1', '5')
    expect([val(b, 'A1'), val(b, 'C1'), val(b, 'D1')]).toEqual([6, 12, 5])
    type(b, 'E1', '=E1+1')
    expect(val(b, 'E1')).toBe(ERR.CIRC)
  })

  it('handles a long chain without overflowing the stack', () => {
    const b = book()
    type(b, 'A1', '1')
    const edits = []
    for (let r = 1; r < 5000; r++) edits.push({ r, c: 0, cell: { t: 'n' as const, f: `A${r}+1`, typed: true } })
    b.setCells(0, edits)
    expect(val(b, 'A5000')).toBe(5000)
    type(b, 'A1', '101')
    expect(val(b, 'A5000')).toBe(5100)
  })

  it("keeps a file formula's cached value when it uses an unknown function", () => {
    const b = book({ Sheet1: { A1: { t: 'n', v: 1 }, B1: { t: 'n', v: 42, f: 'XLOOKUP(A1,E1:E2,F1:F2)' }, C1: { t: 'n', v: 9, f: 'B1+1' } } })
    type(b, 'A1', '2')
    expect(val(b, 'B1')).toBe(42)
    expect(b.cell(0, 0, 1)?.stale).toBe(true)
    expect(val(b, 'C1')).toBe(43)
    type(b, 'B2', '=XLOOKUP(1,C1:C2,D1:D2)')
    expect(val(b, 'B2')).toBe(ERR.NAME)
  })

  it('recomputes after inserting and deleting rows', () => {
    const b = book()
    type(b, 'A1', '1')
    type(b, 'A2', '2')
    type(b, 'A3', '=SUM(A1:A2)')
    b.insertRows(0, 1, 1)
    expect(b.cell(0, 3, 0)?.f).toBe('SUM(A1:A3)')
    type(b, 'A2', '5')
    expect(val(b, 'A4')).toBe(8)
    b.deleteRows(0, 0, 1)
    expect(b.cell(0, 2, 0)?.f).toBe('SUM(A1:A2)')
    expect(val(b, 'A3')).toBe(7)
    type(b, 'B1', '=A1')
    b.deleteRows(0, 0, 1)
    expect(b.cell(0, 0, 1)?.f).toBeUndefined()
    expect(b.cell(0, 1, 0)?.f).toBe('SUM(A1:A1)')
    expect(val(b, 'A2')).toBe(2)
  })
})
