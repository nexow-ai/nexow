# Discord

Community platform read through the **Discord REST API v10** with a bot token. A
**SOCIAL** connector: it serves a **feed of channel messages** (`SocialPost[]`), not
candles — a widget reads it with `ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

- **Bot token** (required) — create an app + bot at the
  [Discord developer portal](https://discord.com/developers/applications), enable the
  **Message Content intent**, and invite the bot to your server with the
  *View Channels* + *Read Message History* permissions.
- **Default channel ID** (optional) — used when a feed call passes no `channel`.
  (Enable Developer Mode in Discord to copy channel ids.)

Proxy-only: the token transits `/api/connections/discord` and is attached server-side as
`Authorization: Bot`. Only read endpoints are reachable (`/users/@me`, `/channels/...`).

## Read a feed

```js
// Latest messages from one channel (numeric channel id, newest first):
const posts = await ctx.data.feed({ provider: 'discord', channel: '123456789012345678', limit: 25 })
```

- A `channel` (or the connection's default) is **required** — Discord has no keyword
  search over channel history, so `query` is ignored.
- Each `SocialPost`: `author` = display name, `handle` = username, `metrics.likes` = the
  sum of reaction counts, `media` = attachment URLs.

## Limits

- The messages endpoint caps a page at 100; the adapter clamps your `limit` to that.
- An empty feed usually means missing permissions in that channel (or the Message
  Content intent is off) — Discord returns messages with empty `content` without it.
