// CSV export of app collection rows — RFC 4180, pure, no DOM.
//
// Rows are `widget_app_rows.data` objects plus the bookkeeping columns the Data tab shows.
// Nested objects are flattened ONE level (`address.city`), deeper structures and arrays are
// serialised as JSON so nothing is silently lost; the spreadsheet that opens the file sees
// every value the row had, just not as columns past the first level.

export type CsvRow = Record<string, unknown>

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** Flatten one level of nesting: `{ a: { b: 1 } }` → `{ 'a.b': 1 }`. */
export function flattenRow(row: CsvRow): CsvRow {
  const out: CsvRow = {}
  for (const [key, value] of Object.entries(row)) {
    if (isPlainObject(value)) {
      for (const [sub, inner] of Object.entries(value)) out[`${key}.${sub}`] = inner
    } else {
      out[key] = value
    }
  }
  return out
}

/** Column order: first-seen across all rows, after flattening. */
export function csvColumns(rows: readonly CsvRow[]): string[] {
  const seen = new Set<string>()
  for (const row of rows) for (const key of Object.keys(flattenRow(row))) seen.add(key)
  return [...seen]
}

export function csvCell(value: unknown): string {
  let text: string
  if (value === null || value === undefined) text = ''
  else if (typeof value === 'string') text = value
  else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') text = String(value)
  else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  }
  // RFC 4180: quote when the field contains a separator, a quote or a line break;
  // an embedded quote is doubled.
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

/**
 * Serialise rows to CSV. `columns` fixes the header order (and drops anything not listed);
 * omitted, the columns are the union of the flattened keys in first-seen order. CRLF line
 * endings per the RFC; no trailing newline after the last record.
 */
export function rowsToCsv(rows: readonly CsvRow[], columns?: readonly string[]): string {
  const flat = rows.map(flattenRow)
  const cols = columns ?? csvColumns(rows)
  const lines = [cols.map(csvCell).join(',')]
  for (const row of flat) lines.push(cols.map((c) => csvCell(row[c])).join(','))
  return lines.join('\r\n')
}
