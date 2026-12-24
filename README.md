# SubGrid for Reddit (Chrome Extension — Manifest V3)

**SubGrid** displays all of your joined Reddit subreddits (`r/...`) and followed users (`u/...`) in one clean, responsive visual grid. Every card shows the community or user thumbnail alongside two simple actions:

1. **Info** — Opens the subreddit or user profile in a new tab.
2. **Unsubscribe / Unfollow** — Immediately unsubscribes or unfollows directly via your active Reddit browser session, with an **Undo** toast in case you change your mind.

## Features

- **Zero API keys or OAuth setup**: Uses your existing logged-in Reddit session in Chrome.
- **Subreddits & followed users together**: Automatically separates `r/` communities and `u/` followed profiles with instant filter tabs (`All`, `Subreddits`, `Users`).
- **Thumbnails with graceful fallbacks**: Displays community icons, user avatars, and subtle banner backdrops, falling back cleanly to color monograms when an icon is missing.
- **Fast search & sorting**: Filter by name or description (`/` shortcut), sort alphabetically or by member count, and optionally hide `18+` items.
- **Safe one-click cleanup**: Smooth removal animation plus a timed **Undo** toast to re-subscribe/re-follow in one click.
- **Dark & Light theme**: Follows your system preference and remembers your toggle choice.

## Install (Load Unpacked in Chrome)

1. Open Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** using the toggle in the top-right corner.
3. Click **Load unpacked** and select this directory (`/Users/schykle/Antigravity-SubGrid`).
4. Pin **SubGrid for Reddit** to your toolbar and click its icon to open the grid page.
5. Make sure you are signed in to [reddit.com](https://www.reddit.com) in Chrome.

## Permissions Explained

- `host_permissions: ["https://*.reddit.com/*"]`: Allows the extension page to fetch your subscriptions (`/api/me.json`, `/subreddits/mine/subscriber.json`) and send unsubscribe/re-subscribe actions (`/api/subscribe`) using your active Reddit cookies.
- `declarativeNetRequestWithHostAccess` (`rules.json`): Sets valid `Origin` and `Referer` headers on extension-initiated `POST /api/subscribe` requests while excluding normal Reddit tabs (`excludedInitiatorDomains: ["reddit.com"]`).
- `storage`: Saves your light/dark theme preference locally.

## Project Structure

- `manifest.json` — Manifest V3 extension configuration
- `rules.json` — Declarative Net Request header rules for Reddit subscribe/unsubscribe requests
- `background.js` — Service worker that opens or focuses the SubGrid tab when clicking the extension icon
- `reddit-api.js` — Reddit session, pagination, normalization, and subscribe/unsubscribe client
- `grid.html`, `grid.css`, `grid.js` — SubGrid full-tab UI
- `icons/` — Extension toolbar and store icons (16, 32, 48, 128 px)
