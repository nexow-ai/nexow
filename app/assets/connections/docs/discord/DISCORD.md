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
  search over channel history, so `query` is ignored. With no channel at all the call
  throws *"Pass a channel id to read from Discord"*.
- Each `SocialPost`: `id` = message id, `author` = `global_name` (display name) falling back
  to username, `handle` = username, `channel` = the numeric **channel id** (not a name —
  the message payload carries no channel name), `text` = `content`, `createdAt` = unix
  seconds, `metrics.likes` = the sum of all reaction counts, `media` = attachment URLs.
- **`url` is never set.** A Discord message link needs the guild id, which the messages
  payload does not carry — build your own link if you know the guild
  (`https://discord.com/channels/<guildId>/<channelId>/<messageId>`).

## Limits

- `limit` defaults to **25**; the messages endpoint caps a page at 100, so the adapter
  clamps your `limit` to that.
- An empty feed usually means missing permissions in that channel (or the Message
  Content intent is off) — Discord returns messages with empty `content` without it.
