# Save to Nexow — browser extension

The desktop half of [inbound sharing](../docs/share-to-boards.md). Web Share
Target only fires from an OS share sheet, which desktop browsers barely use —
nobody hits "share" on youtube.com in a tab. This extension opens the **same
`/share` route** the phone share sheet does, from a toolbar button or the
right-click menu.

It holds no credentials, requests no host permissions, and calls no API. It
opens a URL; the web app does everything else.

## Install (unpacked)

1. `chrome://extensions` → enable **Developer mode**.
2. **Load unpacked** → pick this `extension/` folder.
3. Optional: extension **Details → Extension options** → point it at your own
   instance or `http://localhost:3000` while developing.

Works in Chrome and Edge. Firefox needs `background.scripts` instead of
`background.service_worker`; it is otherwise the same code.

## Use

- **Toolbar button** — saves the current tab.
- **Right-click a link** — saves that link.
- **Right-click an image or video** — saves that media's URL.
- **Right-click the page** — saves the page.

Each opens `/share?url=…&title=…`, where you pick a board. The last board used
is one big button, so it is two clicks after the first time.

## Permissions, and why each one

| Permission | Why |
|---|---|
| `contextMenus` | the right-click entries |
| `storage` | remembers the Nexow address from the options page |
| `activeTab` | reads the current tab's URL + title, granted only for the click that requested it — no standing access to any site |

## Publishing

Not published. Zip the folder for the Chrome Web Store when it is worth the
review cycle; the manifest is store-ready apart from a listing screenshot.
