# WhatsApp

The user's **WhatsApp**, linked by scanning a **QR code** with their phone, like WhatsApp
Web (**Fast Connector** — no keys). A **CHAT** connector: it serves **chats and messages**,
not candles — a widget reads it with `ctx.data.chats(...)` / `ctx.data.chatMessages(...)`,
never `history()`/`subscribe()`.

## Connect

In the connect form tick the risk notice, press **Link WhatsApp**, then on the phone open
WhatsApp → *Linked devices* → *Link a device* and scan the code. The QR rotates about every
20 seconds. The link is held by Nexow's server; the browser never gets any credential.

> **Unofficial protocol.** This uses WhatsApp's multi-device web protocol, not Meta's
> business API. Meta may limit or block linked numbers. Nexow never sends anything on its
> own and never mass-messages.

## Read chats

```js
// Newest chats first; q filters by name or number:
const chats = await ctx.data.chats({ provider: 'whatsapp', limit: 20 })
const chats = await ctx.data.chats({ provider: 'whatsapp', q: 'ana' })

// One conversation, oldest first; page back with `before` (ISO datetime):
const messages = await ctx.data.chatMessages({ provider: 'whatsapp', chat: chats[0].id, limit: 50 })
```

- `ChatSummary` = `{ id, name, isGroup, lastMessageAt, lastPreview }`. `id` is the phone
  number (no `+`) or a group id.
- `ChatMessage` = `{ id, chatId, fromMe, author, authorName, type, text, status, sentAt }`.
  In groups `author` is the sender's number; `status` (own messages) is sent / delivered / read.
- `text` is plain text. Media shows as a label with its caption (`[Image] sunset`); the files
  themselves are **not** available.
- Only messages seen **after linking** (plus the recent history WhatsApp sends at pairing)
  exist — there is no full archive.
- `limit`: chats default 30, max 100; messages default 50, max 200.

## Limits

- **Read-only from widgets.** Sending is only possible through the Copilot, which shows the
  recipient and the exact text and asks the user to confirm every message. It can only write
  into **existing chats**; it cannot start a conversation with a new number.
- Private data: never put chats in a shared/published widget's data.
- If the phone stays offline for ~2 weeks, WhatsApp unlinks the device: scan again.
