# Travel, sports and work tools (the user's own credentials)

Nexow's server attaches each connection's credentials to every call. Every
venue here except GitHub is **read-only**: nothing is booked, posted, edited or
deleted. GitHub can also change things when the user allowed it (see below).
Read them with `ctx.data.venueGet({ provider, path, params })`. For a POST
read, pass the JSON as `params.body = JSON.stringify(...)`.
`history()` / `subscribe()` throw.

## Duffel (`provider: 'duffel'`)

An **access token** (`duffel_test_…` for test airlines, `duffel_live_…`).

**Flight search:** a POST to `/air/offer_requests`, with
`params: { return_offers: 'true', body: JSON.stringify({ data: { slices, passengers, cabin_class } }) }`.
- The answer is `data.offers[{ total_amount, total_currency, owner, slices }]`.
- A search books and charges nothing.
- Orders (bookings) and payments are refused.

Reference data: `/air/airports`, `/air/airlines`, `/places/suggestions` (`query`).
Earlier searches: `/air/offer_requests/<id>`, `/air/offers` (`offer_request_id`).

## FlightAware AeroAPI (`provider: 'flightaware'`)

An **AeroAPI key**. FlightAware bills each query, so cache in the widget.

| Read | Path |
| --- | --- |
| Flight | `/aeroapi/flights/<ident>` (e.g. `UAL1`), `/aeroapi/flights/<fa_flight_id>/position`, `/track` |
| Airport | `/aeroapi/airports/<code>`, `/flights/departures`, `/flights/arrivals`, `/delays` |
| Operator | `/aeroapi/operators/<code>/flights` |
| Schedules | `/aeroapi/schedules/<date_start>/<date_end>` (`origin`, `destination`, `airline`) |
| Usage | `/aeroapi/account/usage` |

Alerts (POST) are not available.

## Football-Data.org (`provider: 'football_data'`)

An **API token**. The free tier covers the main European competitions at 10
calls a minute.

| Read | Path |
| --- | --- |
| Matches | `/v4/competitions/<code>/matches` (`status`, `matchday`, `dateFrom`, `dateTo`), `/v4/matches` (today) |
| Standings | `/v4/competitions/<code>/standings` |
| Scorers | `/v4/competitions/<code>/scorers` |
| Team | `/v4/teams/<id>`, `/v4/teams/<id>/matches` |

Competition codes: `PL`, `PD`, `SA`, `BL1`, `FL1`, `CL`, `ELC`, `DED`, `PPL`,
`EC`, `WC`.

## GitHub (`provider: 'github'`)

A **personal access token** (fine-grained or classic) plus the connection's
**Access**: read only (default), read and write with the user confirming each
change, or read and write also in the background (widget backends and agents).
What a call may reach is also limited by the token's own permissions.

**Read** with `ctx.data.venueGet`:
- Any REST **GET**: `/user/repos`, `/repos/<o>/<r>/pulls`, `/issues`,
  `/commits`, `/compare/<base>...<head>`, `/actions/runs`, `/releases`,
  `/notifications`, `/search/issues` (`q`)…
- GraphQL **queries**: `path: '/graphql'`, `params.body = JSON.stringify({ query, variables })`.
- Page with `per_page` (max 100) and `page`.

**Change** with `ctx.data.venueSend({ provider: 'github', method, path, params, body })`:

| Change | Call |
| --- | --- |
| Open an issue | `POST /repos/<o>/<r>/issues` `{ title, body, labels, assignees }` |
| Edit or close an issue | `PATCH /repos/<o>/<r>/issues/<n>` `{ state: 'closed' }` |
| Comment (issue or PR) | `POST /repos/<o>/<r>/issues/<n>/comments` `{ body }` |
| Open a pull request | `POST /repos/<o>/<r>/pulls` `{ title, head, base, body, draft }` |
| Review a pull request | `POST /repos/<o>/<r>/pulls/<n>/reviews` `{ event: 'APPROVE', body }` |
| Merge | `PUT /repos/<o>/<r>/pulls/<n>/merge` `{ merge_method: 'squash' }` |
| Create or update a file | `PUT /repos/<o>/<r>/contents/<path>` `{ message, content (base64), sha, branch }` |
| Run a workflow | `POST /repos/<o>/<r>/actions/workflows/<file>/dispatches` `{ ref, inputs }` (null on success) |
| Re-run failed jobs | `POST /repos/<o>/<r>/actions/runs/<id>/rerun-failed-jobs` |
| GraphQL mutation | `POST /graphql` `{ query, variables }` |

**MCP**: every tool of GitHub's own MCP server.
- `ctx.data.mcpTools({ provider: 'github', query: 'pull request' })` →
  `[{ name, description, inputSchema, readOnly, destructive }]`. A read-only
  connection lists only the read-only tools.
- `ctx.data.mcpCall({ provider: 'github', tool, args })` → `{ data, text, resources }`.
- Tool names and arguments change over time: read `inputSchema`, do not guess.
- File contents come back in `resources[0].text`; a pull request's diff in `text`.

Errors carry GitHub's own reason. A 404 on something that exists means the
token cannot see it.

## Airtable (`provider: 'airtable'`)

A **personal access token** with `data.records:read` and `schema.bases:read`,
limited to the bases you choose.

| Read | Path |
| --- | --- |
| Bases | `/v0/meta/bases` |
| Tables and fields | `/v0/meta/bases/<baseId>/tables` |
| Records | `/v0/<baseId>/<table>` (`maxRecords`, `view`, `filterByFormula`, `sort[0][field]`, `offset`) |

## HubSpot (`provider: 'hubspot'`)

A **private app token** with `crm.objects.*.read` scopes.
- Lists: `/crm/v3/objects/<deals|contacts|companies|tickets>` (`properties`, `limit`, `after`).
- Search (POST read): `/crm/v3/objects/<type>/search` with `{ filterGroups, sorts, properties, limit }`.
  Batch read is also available.
- Other reads: `/crm/v3/pipelines/<type>`, `/crm/v3/owners`, `/account-info/v3/details`.
- Create, update and archive are refused.

## Microsoft 365 (`provider: 'microsoft365'`)

The user's own **Entra app registration**. The connection needs:
- the tenant ID;
- the client ID;
- a client secret;
- **application** permissions with admin consent: `User.Read.All` (needed to
  connect), plus `Mail.Read`, `Calendars.Read`, `Files.Read.All` or
  `Sites.Read.All` as needed.

Nexow's server exchanges these for an app-only token. With an app-only token
there is no `/me`: address users by id or email.

| Read | Path (all GET under `/v1.0/`) |
| --- | --- |
| Mail | `/v1.0/users/<upn>/messages` (`$top`, `$select`, `$filter`) |
| Calendar | `/v1.0/users/<upn>/calendarView` (`startDateTime`, `endDateTime`) |
| Files | `/v1.0/users/<upn>/drive/root/children`, `/v1.0/sites/<id>/drive/root/children` |
| Excel | `/v1.0/users/<upn>/drive/items/<id>/workbook/worksheets/<name>/usedRange` |
| Directory | `/v1.0/users`, `/v1.0/groups` |
