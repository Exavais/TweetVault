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

### Browser extension (Chrome / Edge)

See [extension/README.md](extension/README.md) to load the unpacked Manifest V3 extension for one-click clipping directly on `x.com`.
