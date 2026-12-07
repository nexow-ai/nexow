# Google Tasks

The user's own **Google Tasks**, read-only, via
`ctx.data.venueGet({ provider: 'google_tasks', path, params })`.

## Connect

**Fast Connector**: "Connect with Google" in the connect form, no keys. Nexow's server keeps
the Google tokens **encrypted**; the browser never sees them. One Google sign-in covers every
Google connector: connecting this one only adds its read-only permission.

## Paths

| Path | Params |
|---|---|
| `/tasks/v1/users/@me/lists` | `maxResults` (≤100), `pageToken` |
| `/tasks/v1/users/@me/lists/<listId>` | |
| `/tasks/v1/lists/<listId>/tasks` | `showCompleted`, `showHidden`, `dueMin`, `dueMax` (RFC 3339), `maxResults` (≤100), `pageToken` |
| `/tasks/v1/lists/<listId>/tasks/<taskId>` | |

```js
const { items: tasks = [] } = await ctx.data.venueGet({
  provider: 'google_tasks',
  path: '/tasks/v1/lists/@default/tasks',
  params: { showCompleted: false, maxResults: 100 }
})
```

- `@default` is the user's default list.
- A task: `{ id, title, notes, status: 'needsAction'|'completed', due, completed, parent }`.
  `due` carries only the date (Google ignores the time part).

## Limits

- **Read-only.** Only the paths listed above are reachable; anything else is refused (400).
- **Owner-only.** It reads the signed-in user's own Google account, so it cannot feed a
  published widget, data feed or widget API (those requests are refused).
- Google's own errors come back as-is (e.g. a 403 naming the reason). A 412 means the
  Google grant is gone: reconnect.
