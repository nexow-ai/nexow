# Google Sheets

Local reference for the Google Sheets connector in Nexow. Google Sheets is a **spreadsheet** connector (`kind: db`, `dbType: sheet`), not a market venue: it serves a range of the user's own spreadsheet as a table, so a widget reads from it with `ctx.data.sheet(...)` / `ctx.data.sheetTabs(...)` rather than `history()` / `subscribe()` — and rather than `ctx.data.query()`, because a spreadsheet has no query language.

## Overview

Nexow talks to the **Sheets API v4** over plain REST (`spreadsheets.get` for tab metadata, `spreadsheets.values.get` for a range) — no SDK (`googleapis` is too heavy for the Workers bundle). Two credentials are accepted and the **shape of what was pasted** picks the path, so there is no mode to get wrong:

| Credential                | Reaches                                                      | Setup |
| ------------------------- | ------------------------------------------------------------ | ----- |
| **Service-account JSON key** (starts with `{`) | Any spreadsheet **shared with the key's `client_email`**, including private ones | Google Cloud → IAM → Service accounts → Keys → Add key → JSON, then share the file with that email (Viewer is enough) |
| **API key** (anything else) | Only spreadsheets shared as **"anyone with the link can view"** | Google Cloud → APIs & Services → Credentials → Create credentials → API key |

Either way the Google Sheets API must be enabled for the credential's project.

| Property      | Value                                                           |
| ------------- | --------------------------------------------------------------- |
| **Endpoint**  | `https://sheets.googleapis.com/v4/spreadsheets/<spreadsheetId>`  |
| **Auth**      | Service-account JSON → server-minted OAuth Bearer token, **or** `?key=<API key>` |
| **Output**    | JSON (`values: unknown[][]`, ragged — trailing empty cells omitted) |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct |
| **Access**    | **Read-only** — there is no write/append call                    |

### Why proxy-only

1. **The credential is a private key** — a service-account JSON key can't be handed to browser-run widget code; the server signs the JWT and holds the resulting token.
2. **Read-only enforcement by scope** — the minted token requests **only** `https://www.googleapis.com/auth/spreadsheets.readonly`, so Google itself refuses any write no matter what arrives. The route calls only the two read endpoints. (The API-key path is read-only by construction: Google rejects writes authenticated by an API key.)
3. **No CORS** — `sheets.googleapis.com` sends no `Access-Control-Allow-Origin` for our origin, so even the lighter API-key path can't be called from the browser.

The credential transits the proxy but is never persisted or logged server-side.

## Connecting

| Field                        | Stored as          | Notes |
| ---------------------------- | ------------------ | ----- |
| Service account JSON or API key | `apiKey` credential | Required. A pasted JSON key file must contain `client_email` and a PEM `private_key`. |
| Default spreadsheet          | `meta.spreadsheet` | Optional. Id **or** full URL — used when a call names no `spreadsheet`. |

`validate()` checks a pasted key file's shape client-side (fails fast on a bad paste before any network round-trip). When a default spreadsheet is set it also reads that file's tab list, which proves the credential, the sharing and the id in one cheap call. With no default spreadsheet there is nothing to prove a credential against — Google has no "whoami" for spreadsheets — so the connection is accepted and the first read reports any real problem with sharing guidance attached.

## Reading a range from a widget

```js
const table = await ctx.data.sheet({
  provider: 'google_sheets',
  spreadsheet: 'https://docs.google.com/spreadsheets/d/1AbC…/edit#gid=0',
  sheet: 'Budget 2026',
  range: 'A1:F200',
  limit: 500
})
// table = { columns: ['Month','Category','Amount', …],
//           rows: [{ Month: 'Jan', Category: 'Rent', Amount: 1200 }, …],
//           rowCount: 199, spreadsheetId: '1AbC…', sheet: 'Budget 2026', range: "'Budget 2026'!A1:F200" }
```

- **`spreadsheet`** — the file id, or any `https://docs.google.com/spreadsheets/d/<ID>/…` URL (the id is extracted). Omit only when the connection has a default file.
- **`sheet`** — the TAB name, exactly as it appears in the spreadsheet.
- **`range`** — A1 notation. Unqualified (`'A1:D100'`) it applies to `sheet`; qualified (`'Sheet1!A1:D100'`) it carries its own tab and `sheet` is ignored.
- Omit **both** `sheet` and `range` to read the first visible tab (the row cap is pushed into the range, so a huge sheet is not downloaded to be thrown away).
- **`header`** — default `true`: the first row becomes the column names. `false` names columns by spreadsheet letter (`A`, `B`, `C`…).
- **`limit`** — caps data rows (hard ceiling 20,000).
- **`provider`** — pass `'google_sheets'` explicitly.

### Result shape

`SheetTable = { columns, rows, rowCount, spreadsheetId, title?, sheet?, range? }` — `columns`/`rows`/`rowCount` are exactly the `QueryResult` shape, so anything that renders a SQL result renders a sheet.

- **Column names** come from the header row. A blank header cell falls back to its spreadsheet letter; a duplicate name gets a `_2`, `_3` suffix (rows are keyed by name, so identical names would drop a column's data).
- **Width** is the widest row, not the header's — a short header never truncates real columns.
- **Cells**: numbers and booleans keep their JSON type (`valueRenderOption=UNFORMATTED_VALUE`); an empty cell is `null`; dates/times come back as the spreadsheet's own **formatted string** (`dateTimeRenderOption=FORMATTED_STRING`) rather than a serial number — parse them from the string.

## Listing tabs

```js
const tabs = await ctx.data.sheetTabs({ provider: 'google_sheets', spreadsheet: '1AbC…' })
// [{ title: 'Budget 2026', sheetId: 0, index: 0, rowCount: 1000, columnCount: 26 }, …]
```

Call this when the user names a file but not a tab, then feed a real `title` back into `ctx.data.sheet({ sheet })`. Never assume `'Sheet1'` — it is the default name only for untouched files. Non-grid tabs (charts, objects) are omitted; hidden tabs are listed with `hidden: true` and still read.

## Errors

Thrown (not returned as a status) — catch and render the message:

| Situation | What the message says |
| --------- | --------------------- |
| 403, service account | Share the spreadsheet with the service account's `client_email`, and enable the Sheets API for its project |
| 403, API key | An API key only reads link-viewable files — share the file, or connect a service-account key |
| 404 | Check the spreadsheet id and the sharing, per credential type |
| `Unable to parse range` | Use A1 notation and pass the tab name exactly as it appears |
| OAuth `invalid_grant` | The pasted key was rejected — check it and that the account still exists |

## Limits and shape notes

- **20,000 rows** hard ceiling per read, applied after parsing; pass `limit` or a narrow `range` to stay well under it.
- **Read-only**: there is no append/update call. If a user asks to write into their sheet, say so plainly.
- A spreadsheet's declared `rowCount`/`columnCount` (from `sheetTabs`) is the ALLOCATED grid, not how many rows hold data — a fresh sheet reports 1000 rows with 3 filled.

## Where the code lives

- Adapter: `app/connections/providers/google-sheets.ts` (browser-safe forwarder; `fetchSheet` + `listSheetTabs`).
- Proxy: `server/api/connections/google-sheets.post.ts`; spreadsheet-id parsing, A1 range building, value/tab mapping and the error mapper in `server/utils/googleSheets.ts`; the shared service-account JWT/token machinery in `server/utils/googleAuth.ts`.
