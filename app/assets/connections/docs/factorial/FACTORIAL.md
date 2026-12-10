# Factorial

Factorial employees and time off. Official API of factorialhr.com.

**Keyed, read-only.** The user connects their own Factorial credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'factorial', path, params })` — `path` is the REST path on `https://api.factorialhr.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `employees` — Employees.

```
GET /api/2025-07-01/resources/employees/employees
```

```js
const data = await ctx.data.venueGet({ provider: 'factorial', path: '/api/2025-07-01/resources/employees/employees' })
```

### `leaves` — Time off.

```
GET /api/2025-07-01/resources/timeoff/leaves
```

```js
const data = await ctx.data.venueGet({ provider: 'factorial', path: '/api/2025-07-01/resources/timeoff/leaves' })
```

## Notes

- Credentials: API key. Get them at https://help.factorialhr.com/en_US/how-to-create-an-api-key
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
