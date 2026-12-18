# TweetVault

A local-first personal archive system for X (Twitter) posts, media, tags, and personal notes.

## Features

- **One-click archiving**: URL import with preview & selective media save, batch URL queue, manual upload, JSON import, and a Manifest V3 Chrome/Edge extension (`extension/`) supporting viewable protected tweets
- **Local media storage**: Original images & videos (up to 20 per post), automatic FFmpeg video thumbnails, SHA-256 deduplication audit, Spoiler blur/reveal/hide, single natural ratio + horizontal Carousel, and unified Image/Video Viewer
- **Organization & review**: Timeline pagination, Favorites & Pinning, pure Media Gallery (`/gallery`), Library management (`/library`) for authors (with full avatar/display-name/@username history) & tags
- **Fast search**: SQLite FTS5 multi-keyword search with result highlighting, historical author name matching, date ranges, and media filters
- **Backup & restore**: JSON export/restore plus crash-consistent full SQLite + media archive backups

## Quick Start

### Single-process local mode (recommended for daily use)

```bash
./scripts/start.sh
# Open http://127.0.0.1:8000
```

Pass `--build` (`./scripts/start.sh --build`) after frontend edits to rebuild `frontend/dist`.

### Development mode (hot reload)

```bash
./scripts/dev.sh
# Backend: http://127.0.0.1:8000 | Frontend: http://localhost:5173
```

### Full local backup (SQLite + media storage)

```bash
./scripts/backup.sh
# Creates backups/tweetvault-backup-YYYYMMDD-HHMMSS.tar.gz
```

### Windows Native Usage (Custom Data Drive, e.g. `D:\TweetVaultData`)

You can develop in WSL and run daily directly on Windows with all data stored on another drive:

1. Copy `tweetvault.env.bat.example` to `tweetvault.env.bat` in the project root and set:
   ```bat
   set "TWEETVAULT_DATA_DIR=D:\TweetVaultData"
   ```
2. Double-click `scripts\start.bat` (or `scripts\start-silent.vbs` to run without a console window).
   - Automatically creates an isolated Windows virtualenv (`backend\.venv-win`, leaving WSL's `backend\.venv` untouched), installs dependencies on first run, stores `tweetvault.db` + `storage/` under `D:\TweetVaultData`, and opens `http://127.0.0.1:8000`.
3. Run `scripts\backup.bat` anytime to create a crash-consistent `.tar.gz` backup under `D:\TweetVaultData\backups\`.

### Browser extension (Chrome / Edge)

See [extension/README.md](extension/README.md) to load the unpacked Manifest V3 extension for one-click clipping directly on `x.com`.
