# Custom API

Bring-your-own REST API. Not a vendor — a generic connector the user points
at **any** base URL, with optional auth, so widgets can read from an
endpoint outside the curated catalog. Venue id: `custom_api`.

## What the user configures (connect form)

| Field | Stored as | Notes |
| --- | --- | --- |
| Base URL | `meta.baseUrl` | Must be `https://`. Every call is path-relative to this. |
| Authentication | `meta.authType` | `none` \| `header` \| `bearer` \| `query`. |
| Header name | `meta.authHeaderName` | Used only when `authType: 'header'`, e.g. `X-API-Key`. |
| Query parameter name | `meta.authQueryParam` | Used only when `authType: 'query'`, e.g. `api_key`. |
| API key | `apiKey` (credential) | Optional — blank is valid when `authType: 'none'`. |

`validate()` only checks the base URL parses and is `https:` — it does not
ping the endpoint (the real SSRF/host boundary is enforced server-side on
every call, not just at connect time).

A user can create **multiple** `custom_api` connections (e.g. staging +
prod) — each is a separate, separately-labeled Connection row, not a
multi-account credential. `multiAccount` is `false`.

## What it does / method exposed

Widgets read from a custom API connection with **`ctx.data.customApi({ provider: 'custom_api', path, params, connectionId? })`** — never `history()`/`subscribe()` (both throw immediately, pointing the caller at `customApi()`).

- `path` — relative to the connection's own base URL, e.g. `/v1/items`. Must
  start with `/`; no `..`, no `//`, no `://` (checked client-side for a fast
  error and again, authoritatively, server-side).
- `params` — plain query-string key/values appended to the request.
- `connectionId` — required once the user has connected **more than one**
  Custom API; each connection's label is listed on its card. Omit only when
  there's exactly one.
- Widget code never chooses the host, headers, or auth mechanism — only
  `path`/`params`. The connection's configured header/bearer/query auth is
  attached automatically, server-side.

Returns `HttpResult`:

```ts
{ status: number, data: unknown, text: string, cached?: boolean }
```

- `status` is the upstream HTTP status. **A non-2xx is returned, not
  thrown** — branch on it.
- `data` is the parsed JSON body, or `null` if it didn't parse as JSON (an
  arbitrary user endpoint is not guaranteed to return well-formed JSON) —
  fall back to `text` in that case.
- `text` is always the raw body (capped, see below).

## Routing

Proxy-only, via `server/api/connections/custom-api.post.ts` — **not**
browser-direct. This is the one connector proxy in the codebase whose
upstream host is caller-configured rather than fixed in code, so the whole
security boundary is server-side SSRF-style host validation
(`parseOpenHttpUrl`, the same checks `ctx.data.http()` uses): `https:` only,
no localhost/private/link-local/metadata hosts, and the app's own origin +
the Supabase project host are explicitly blocked so a custom API can't be
pointed back at Nexow's own first-party endpoints. Validation re-runs on the
**fully resolved** URL on every request (not just at connect time), because
`path` arrives fresh from the widget each call.

GET-only in v1 — a generic POST-to-arbitrary-endpoint is explicitly out of
scope (bigger primitive: an outbound webhook/relay).

## Gotchas

- **One redirect hop** is followed, but the auth header/credential is
  **dropped** on the redirect — the key is never forwarded to a host the
  user didn't configure it for.
- If `authType: 'query'`, a widget-supplied `params` entry with the **same
  name** as the configured `authQueryParam` is silently dropped server-side
  — a widget cannot spoof or override the auth value.
- Response body is capped at 512 KB and the request times out at 10s;
  `Content-Length` over the cap is rejected before the body is even read.
- Because the response shape is whatever the user's own API returns, there
  is no fixed schema to document — read `data` defensively, and consider
  making one small exploratory call before building the full widget around
  it (same advice as `ctx.data.http()`).
