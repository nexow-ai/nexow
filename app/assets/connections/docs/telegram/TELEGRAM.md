# Telegram

Messaging platform read through the **Telegram Bot API**. A **SOCIAL** connector: it
serves a **feed of messages** (`SocialPost[]`), not candles — a widget reads it with
`ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

- **Bot token** (required) — create a bot with [@BotFather](https://core.telegram.org/bots#how-do-i-create-a-bot)
  and paste its token. Add the bot to the chats/channels you want to read (for channels,
  as an admin) — the Bot API only sees chats the bot is a member of.
- **Default chat / channel** (optional) — used when a feed call passes no `channel`.

Proxy-only: the token transits `/api/connections/telegram` and is attached server-side.
Only read methods are reachable (`getMe`, `getUpdates`, `getChat`, `getChatMemberCount`).

## Read a feed

```js
// Everything the bot can currently see (across its chats), newest first:
const posts = await ctx.data.feed({ provider: 'telegram', limit: 25 })

// Only one chat/channel — by @username, title, or numeric chat id:
const posts = await ctx.data.feed({ provider: 'telegram', channel: '@mychannel' })
```

- No keyword search (`query` is not supported — the card lists no `social search`).
- The adapter reads `getUpdates` (last ~24h / 100 updates Telegram retains for a bot) and
  filters client-side; it is a recent-activity window, **not** a full channel history.
- Each `SocialPost`: `id` = `<chatId>_<messageId>`, `channel` = `@username`/title,
  `text` = message text or caption, `createdAt` = unix seconds, `url` = `https://t.me/...`
  for public channels.

## Limits

- Bot API tokens are free; `getUpdates` is polled — expect seconds of latency, and note
  a bot in *webhook* mode returns nothing from `getUpdates` (delete the webhook to poll).
- If the feed is empty: check the bot is IN the chat, and that messages arrived after
  the bot joined.
