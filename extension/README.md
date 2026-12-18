# TweetVault Clipper (Chrome / Edge Extension)

One-click local archiving of X (Twitter) posts — including **protected (locked) tweets you are authorized to view in your browser**, long tweets, images (up to 20), and videos — directly to your local TweetVault backend.

## Installation (Chrome / Edge)

1. Start your local TweetVault backend:
   ```bash
   cd backend
   source .venv/bin/activate
   uvicorn app.main:app --reload
   ```
2. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
3. Enable **Developer mode** (开发者模式).
4. Click **Load unpacked** (加载已解压的扩展程序) and select this `extension/` directory.
5. Refresh any already-open `x.com` tabs once so the passive page hook attaches cleanly.

> Note for WSL users: If your repo lives in WSL (`/home/.../tweet-vault/extension`), you can select it directly in Chrome/Edge on Windows via `\\wsl$\Ubuntu\home\...\tweet-vault\extension` (or copy the `extension/` folder to a Windows directory).

## Usage

- Browse `x.com` / `twitter.com` normally.
- Every tweet card has a **Bookmark `+` icon** in its bottom action bar; you can also click the **TweetVault** toolbar icon and press **Save Current X Post**.
- In the popup dialog, review or edit text, select which media to save, toggle **Spoiler**, add comma-separated tags and an optional personal note, then click **Save to Vault**.
- For protected accounts you follow, `page_hook.js` passively captures the tweet metadata (including exact `twitter_id`, high-res images, and MP4 video URLs) already loaded by your browser session.

## Security & Privacy Guarantees

- **Zero cookie / token access**: Does not request `cookies` permission and never reads or transmits your X `auth_token` or session headers.
- **No extra scraping requests**: Passively reads tweet JSON that X already loaded for the page you are viewing.
- **Localhost only**: `background.js` enforces that the configured API URL is strictly `127.0.0.1` or `localhost`. Duplicate checks use local-only `GET /api/archives/lookup` and never leak protected tweet IDs to external services.
