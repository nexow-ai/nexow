# Gmail

The user's **Gmail**, connected with one click (**Fast Connector**: "Connect with Google"
— no keys). A **MAIL** connector: it serves **threads and messages**, not candles — a
widget reads it with `ctx.data.mail(...)` / `ctx.data.mailThread(...)`, never
`history()`/`subscribe()`.

## Connect

Sign in with Google and **tick every permission** (read and send) — an incomplete
grant is refused. Nexow's server stores the Google tokens **encrypted**; the browser
never sees them.

> Gmail access is a Google *restricted* scope: until Nexow's Google app is verified,
> users see an "unverified app" screen and the app is capped at 100 users.

## Read mail

```js
// The inbox (newest first), or a Gmail search:
const { threads, nextPageToken } = await ctx.data.mail({ provider: 'gmail', limit: 20 })
const { threads } = await ctx.data.mail({ provider: 'gmail', q: 'from:ana is:unread newer_than:7d' })

// One conversation, oldest first (plain text):
const messages = await ctx.data.mailThread({ provider: 'gmail', id: threads[0].id })
```

- `MailThread` = `{ id, subject, counterpart, counterpartEmail, snippet, date, messageCount, unread, lastDirection }`.
- `MailMessage` = `{ id, threadId, direction, fromName, fromEmail, to[], cc[], subject, text, date, read, attachments: [{ filename, contentType, size }] }`.
- `q` is Gmail search syntax. `limit` defaults to 20, max 50; page with `pageToken`.
- Message `text` is plain text (HTML mail is converted) and capped at 20,000 characters.
- Attachments are listed by name only — their contents are not available.
- Opening a thread does **not** mark it read in Gmail.

## Limits

- **Read-only from widgets.** Replying is only possible through the Copilot, which shows
  the recipient and the exact text and asks the user to confirm every send. Replies stay
  **inside the existing thread** (to its sender) — no new conversations, no chosen recipients.
- Private data: never put mail in a shared/published widget's data.
