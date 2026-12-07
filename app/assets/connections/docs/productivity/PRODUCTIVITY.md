# Notion, Linear and Slack (read-only, the user's own token)

Each connection holds one token, and Nexow's server attaches it. All three are
**read-only**: the proxy only allows the reads listed below.
`history()` / `subscribe()` throw.

## Notion (`provider: 'notion'`)

An **internal integration secret**. The integration only sees the pages and
databases the user has shared with it, so an empty result usually means it was
never shared. The API version is pinned to `2022-06-28`.

| Read | Call |
| --- | --- |
| Search pages/databases | `venueGet({ provider: 'notion', path: '/v1/search', params: { body: JSON.stringify({ query: 'roadmap', filter: { property: 'object', value: 'database' }, page_size: 10 }) } })` |
| Database rows | `path: '/v1/databases/<id>/query'`, `params.body = JSON.stringify({ filter, sorts, page_size: 100, start_cursor })` → `results[].properties` |
| A page / its content | `'/v1/pages/<id>'`, `'/v1/blocks/<id>/children'` (`{ page_size: 100 }`) |
| Users | `'/v1/users'` |

Property values are typed objects. For example, `title[0].plain_text`,
`select.name`, `number`, `date.start`. Page with `has_more` / `next_cursor`.

## Linear (`provider: 'linear'`)

A **personal API key**. There is only one endpoint, GraphQL:
`venueGet({ provider: 'linear', path: '/graphql', params: { body: JSON.stringify({ query, variables }) } })`
→ `{ data }`.
- **Mutations and subscriptions are refused**, as is any body field other
  than `query` / `variables` / `operationName`. The word `mutation` anywhere in
  the document, even in a comment, is refused.
- GraphQL errors throw with Linear's message.
- Examples:
  - `{ issues(first: 50, filter: { state: { type: { nin: ["completed","canceled"] } } }) { nodes { identifier title priority dueDate state { name } assignee { name } } } }`
  - `{ cycles(filter: { isActive: { eq: true } }) { nodes { number progress team { key } } } }`

## Slack (`provider: 'slack'`)

A **bot token** (`xoxb-`, from the user's own Slack app, invited to the
channels) or a **user token** (`xoxp-`, needed for search).
- Feed: `ctx.data.feed({ provider: 'slack', channel: 'C0123ABC', limit: 50 })`
  gives the channel's messages, newest first. `{ query: 'deploy' }` searches
  instead (user token only).
- Raw reads: `venueGet({ provider: 'slack', path: '/api/<method>', params })`,
  for these methods only: `auth.test`, `team.info`, `conversations.list`,
  `conversations.info`, `conversations.history`, `conversations.replies`,
  `conversations.members`, `users.list`, `users.info`, `users.profile.get`,
  `usergroups.list`, `reactions.get`, `pins.list`, `bookmarks.list`,
  `emoji.list`, `search.messages`.
- Slack's `{ ok: false, error }` answers throw, and `missing_scope` names the
  scope needed. Message `ts` is the id; `createdAt` is its unix second. Users
  appear as ids (`U…`), so resolve them via `users.info` / `users.list`.
