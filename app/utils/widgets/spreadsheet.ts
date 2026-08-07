// Excel workbooks attached to the widget composer. The model can't read xlsx
// (a zip of XML), so the workbook is flattened to CSV text on the client before
// staging — the attachment then rides the turn exactly like a picked .csv would.
// SheetJS is heavy (~400KB), so it is only pulled in the first time a workbook
// actually lands here, never on page load.

type FileLike = Pick<File, 'name' | 'type'>

const SPREADSHEET_MIMES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel'
]

export const SPREADSHEET_ACCEPT = ['.xlsx', '.xls', ...SPREADSHEET_MIMES].join(',')

export function isSpreadsheetFile(file: FileLike): boolean {
  if (SPREADSHEET_MIMES.includes(file.type.toLowerCase())) return true
  return /\.(xlsx|xls)$/.test(file.name.toLowerCase())
}

/** Flatten a workbook to CSV — every sheet, each behind a `# Sheet:` header when
 *  there is more than one, so the model can tell (and cite) them apart. */
export async function spreadsheetToCsv(file: File): Promise<string> {
  const mod = await import('xlsx')
  const XLSX = 'read' in mod ? mod : (mod as { default: typeof import('xlsx') }).default
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
  const parts = workbook.SheetNames.map((name) => {
    const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[name]!)
    return workbook.SheetNames.length > 1 ? `# Sheet: ${name}\n${csv}` : csv
  })
  return parts.join('\n\n')
}
