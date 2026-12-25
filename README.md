# SubGrid for Reddit (Chrome Extension — Manifest V3)

**SubGrid** displays all of your joined Reddit subreddits (`r/...`) and followed users (`u/...`) in one clean, responsive visual grid. Every card shows the community or user thumbnail alongside two simple actions:

1. **Info** — Opens the subreddit or user profile in a new tab.
2. **Unsubscribe / Unfollow** — Immediately unsubscribes or unfollows directly via your active Reddit browser session, with an **Undo** toast in case you change your mind.

## Features

- **Zero API keys or OAuth setup**: Uses your existing logged-in Reddit session in Chrome.
- **Subreddits & followed users together**: Automatically separates `r/` communities and `u/` followed profiles with accessible keyboard-navigable filter tabs (`All`, `Subreddits`, `Users`).
- **Thumbnails with graceful fallbacks**: Displays community icons, user avatars, and subtle banner backdrops (with `no-referrer` privacy protection and HTTPS enforcement), falling back cleanly to color monograms when an icon is missing.
- **Fast search & sorting**: Filter by name or description (`/` shortcut), sort alphabetically or by member count, and optionally hide `18+` items.
- **Safe one-click cleanup**: Smooth removal animation plus a timed **Undo** toast to re-subscribe/re-follow in one click.
- **Dark & Light theme**: Follows your system preference, matches native browser controls (`color-scheme`), respects `prefers-reduced-motion`, and remembers your toggle choice.

## Install (Load Unpacked in Chrome)

1. Open Chrome (version 116+) and navigate to `chrome://extensions/`.
2. Enable **Developer mode** using the toggle in the top-right corner.
3. Click **Load unpacked** and select this cloned `Antigravity-SubGrid` repository folder.
4. Pin **SubGrid for Reddit** to your toolbar and click its icon to open the grid page.
5. Make sure you are signed in to [reddit.com](https://www.reddit.com) in Chrome.

## Permissions & Security

- `host_permissions: ["https://www.reddit.com/*", "https://old.reddit.com/*"]`: Strictly scoped to the two Reddit web origins SubGrid contacts for reading subscriptions (`/api/me.json`, `/subreddits/mine/subscriber.json`) and updating subscriptions (`/api/subscribe`) using your active Reddit cookies.
- `declarativeNetRequestWithHostAccess` (registered dynamically in `dnr-rules.js`): Sets valid `Origin` and `Referer` headers strictly on `POST` requests to `https://www.reddit.com/api/subscribe` and `https://old.reddit.com/api/subscribe` initiated by this extension's own `chrome.runtime.id` (`initiatorDomains`), leaving all other tabs and third-party sites completely untouched. Concurrent sync calls are coalesced and `updateDynamicRules` is skipped whenever existing rules already match.
- `storage`: Saves your light/dark theme preference locally.
- **No `"tabs"` permission required**: Uses Manifest V3 `chrome.runtime.getContexts()` to focus an already-open SubGrid tab without requesting broad tab-URL access.
- **Hardened Extension CSP**: Explicitly restricts `default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `img-src 'self' https:`, `connect-src https://www.reddit.com https://old.reddit.com`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, and `frame-ancestors 'none'` in `manifest.json`.

## Project Structure

- `manifest.json` — Manifest V3 extension configuration (`minimum_chrome_version: 116`)
- `dnr-rules.js` — Dynamic, extension-scoped `declarativeNetRequest` header rules for Reddit subscribe/unsubscribe POST requests
- `background.js` — MV3 service worker that syncs DNR rules and opens or focuses the SubGrid tab
- `reddit-api.js` — Reddit session, pagination, normalization, URL/entity sanitization, and subscribe/unsubscribe client
- `grid-utils.js` — Pure formatting, color, sorting, filtering, and input-guard utilities
- `grid.html`, `grid.css`, `grid.js` — SubGrid full-tab UI
- `icons/` — Extension toolbar and store icons (16, 32, 48, 128 px)
- `tests/` — Automated verification suite (exclude `tests/` when packaging a ZIP for the Chrome Web Store)

## Running Tests

Run the automated test suite (requires Python 3 and Google Chrome installed locally):

```bash
python3 tests/run_tests.py
```
