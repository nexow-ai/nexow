// A blank workbook for the "Insert Spreadsheet" doors (the empty widget's tile and the
// add palette): instead of drafting a chat prompt, they drop a File widget that opens
// the Sheet editor straight away. The xlsx module is lazy-loaded — it is heavy.
import { buildBook, writeXlsx, XLSX_MIME } from '~/files/sheetBuild'

export async function blankSheetFile(name: string): Promise<File> {
  const mod = await import('xlsx')
  const xlsx = 'utils' in mod ? mod : (mod as { default: typeof import('xlsx') }).default
  const book = buildBook([{ name: 'Sheet1', rows: [] }])
  return new File([writeXlsx(xlsx, book)], `${name}.xlsx`, { type: XLSX_MIME })
}
