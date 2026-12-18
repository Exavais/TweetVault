import logging
import re
import shutil
from pathlib import Path

from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

from .config import BACKEND_DIR
from .storage import file_sha256, get_image_dimensions

logger = logging.getLogger(__name__)

TWEET_ID_RE = re.compile(r"(?:twitter\.com|x\.com)/[^/]+/status/(\d+)")


def extract_tweet_id(url: str | None) -> str | None:
    if not url:
        return None
    match = TWEET_ID_RE.search(url)
    return match.group(1) if match else None


def _backup_sqlite_if_needed(engine: Engine) -> None:
    db_file = engine.url.database
    if not db_file or db_file == ":memory:":
        return
    path = Path(db_file)
    if not path.exists():
        return
    backup = path.with_suffix(path.suffix + ".bak")
    if not backup.exists():
        shutil.copy2(path, backup)
        logger.info("Created SQLite backup at %s", backup)


def run_startup_migrations(engine: Engine) -> None:
    """Safely upgrade existing SQLite databases without discarding user data."""
    if not engine.dialect.name.startswith("sqlite"):
        return

    insp = inspect(engine)
    tables = set(insp.get_table_names())
    if not tables:
        return

    needs_backup = False
    archive_cols = {c["name"] for c in insp.get_columns("archives")} if "archives" in tables else set()
    media_cols = {c["name"] for c in insp.get_columns("media")} if "media" in tables else set()
    user_cols = {c["name"] for c in insp.get_columns("users")} if "users" in tables else set()

    if "archives" in tables and (
        "tweet_id" not in archive_cols
        or "is_favorite" not in archive_cols
        or "is_pinned" not in archive_cols
    ):
        needs_backup = True
    if "media" in tables and (
        "width" not in media_cols
        or "height" not in media_cols
        or "sha256" not in media_cols
    ):
        needs_backup = True
    if "users" in tables and "avatar_source_url" not in user_cols:
        needs_backup = True

    if needs_backup:
        _backup_sqlite_if_needed(engine)

    with engine.begin() as conn:
        # 1. Archives: add tweet_id, is_favorite, is_pinned columns and unique index
        if "archives" in tables:
            if "tweet_id" not in archive_cols:
                conn.execute(text("ALTER TABLE archives ADD COLUMN tweet_id VARCHAR"))
            if "is_favorite" not in archive_cols:
                conn.execute(
                    text("ALTER TABLE archives ADD COLUMN is_favorite BOOLEAN NOT NULL DEFAULT 0")
                )
            if "is_pinned" not in archive_cols:
                conn.execute(
                    text("ALTER TABLE archives ADD COLUMN is_pinned BOOLEAN NOT NULL DEFAULT 0")
                )
            rows = conn.execute(
                text("SELECT id, url, tweet_id FROM archives WHERE tweet_id IS NULL")
            ).fetchall()
            seen_ids: set[str] = {
                r[0]
                for r in conn.execute(
                    text("SELECT tweet_id FROM archives WHERE tweet_id IS NOT NULL")
                ).fetchall()
            }
            for archive_id, url, _ in rows:
                tid = extract_tweet_id(url)
                if tid and tid not in seen_ids:
                    conn.execute(
                        text("UPDATE archives SET tweet_id = :tid WHERE id = :id"),
                        {"tid": tid, "id": archive_id},
                    )
                    seen_ids.add(tid)
            conn.execute(
                text(
                    "CREATE UNIQUE INDEX IF NOT EXISTS uq_archives_tweet_id "
                    "ON archives (tweet_id) WHERE tweet_id IS NOT NULL"
                )
            )

        # 2. Users: ensure non-empty unique twitter_id and avatar_source_url
        if "users" in tables:
            if "avatar_source_url" not in user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN avatar_source_url VARCHAR"))

            empty_users = conn.execute(
                text("SELECT id FROM users WHERE twitter_id IS NULL OR TRIM(twitter_id) = ''")
            ).fetchall()
            for (uid,) in empty_users:
                conn.execute(
                    text("UPDATE users SET twitter_id = :tid WHERE id = :id"),
                    {"tid": f"legacy_{uid}", "id": uid},
                )

            dup_groups = conn.execute(
                text(
                    "SELECT twitter_id, MIN(id) AS keep_id "
                    "FROM users GROUP BY twitter_id HAVING COUNT(*) > 1"
                )
            ).fetchall()
            for twitter_id, keep_id in dup_groups:
                dup_ids = [
                    r[0]
                    for r in conn.execute(
                        text("SELECT id FROM users WHERE twitter_id = :tid AND id != :keep_id"),
                        {"tid": twitter_id, "keep_id": keep_id},
                    ).fetchall()
                ]
                for dup_id in dup_ids:
                    if "archives" in tables:
                        conn.execute(
                            text("UPDATE archives SET user_id = :keep_id WHERE user_id = :dup_id"),
                            {"keep_id": keep_id, "dup_id": dup_id},
                        )
                    conn.execute(
                        text("DELETE FROM users WHERE id = :dup_id"),
                        {"dup_id": dup_id},
                    )

            conn.execute(
                text(
                    "CREATE UNIQUE INDEX IF NOT EXISTS uq_users_twitter_id "
                    "ON users (twitter_id)"
                )
            )

        # 3. Media: add width/height/sha256, normalize media_type, backfill image dimensions & hashes
        if "media" in tables:
            if "width" not in media_cols:
                conn.execute(text("ALTER TABLE media ADD COLUMN width INTEGER"))
            if "height" not in media_cols:
                conn.execute(text("ALTER TABLE media ADD COLUMN height INTEGER"))
            if "sha256" not in media_cols:
                conn.execute(text("ALTER TABLE media ADD COLUMN sha256 VARCHAR(64)"))

            conn.execute(
                text("UPDATE media SET media_type = 'image' WHERE LOWER(media_type) LIKE 'image/%'")
            )
            conn.execute(
                text("UPDATE media SET media_type = 'video' WHERE LOWER(media_type) LIKE 'video/%'")
            )

            # Normalize Windows backslashes if any exist
            conn.execute(
                text("UPDATE media SET file_path = REPLACE(file_path, '\\', '/') WHERE file_path LIKE '%\\%'")
            )
            conn.execute(
                text(
                    "UPDATE media SET thumbnail_path = REPLACE(thumbnail_path, '\\', '/') "
                    "WHERE thumbnail_path LIKE '%\\%'"
                )
            )

            img_rows = conn.execute(
                text(
                    "SELECT id, file_path FROM media "
                    "WHERE media_type = 'image' AND (width IS NULL OR height IS NULL)"
                )
            ).fetchall()
            for media_id, rel_path in img_rows:
                full_path = BACKEND_DIR / rel_path
                if full_path.exists():
                    w, h = get_image_dimensions(full_path)
                    if w and h:
                        conn.execute(
                            text("UPDATE media SET width = :w, height = :h WHERE id = :id"),
                            {"w": w, "h": h, "id": media_id},
                        )

            hash_rows = conn.execute(
                text("SELECT id, file_path FROM media WHERE sha256 IS NULL")
            ).fetchall()
            for media_id, rel_path in hash_rows:
                full_path = BACKEND_DIR / rel_path
                if full_path.exists():
                    digest = file_sha256(full_path)
                    if digest:
                        conn.execute(
                            text("UPDATE media SET sha256 = :h WHERE id = :id"),
                            {"h": digest, "id": media_id},
                        )

        # 4. ArchiveTag: deduplicate and add unique index
        if "archive_tags" in tables:
            conn.execute(
                text(
                    "DELETE FROM archive_tags WHERE id NOT IN ("
                    "  SELECT MIN(id) FROM archive_tags GROUP BY archive_id, tag_id"
                    ")"
                )
            )
            conn.execute(
                text(
                    "CREATE UNIQUE INDEX IF NOT EXISTS uq_archive_tag "
                    "ON archive_tags (archive_id, tag_id)"
                )
            )

        # 5. UserProfileHistory: backfill initial snapshot for existing users
        if "users" in tables and "user_profile_history" in tables:
            conn.execute(
                text(
                    "INSERT INTO user_profile_history "
                    "(user_id, username, display_name, avatar_path, avatar_source_url, recorded_at) "
                    "SELECT u.id, u.username, u.display_name, u.avatar_path, u.avatar_source_url, CURRENT_TIMESTAMP "
                    "FROM users u "
                    "WHERE NOT EXISTS ("
                    "  SELECT 1 FROM user_profile_history h WHERE h.user_id = u.id"
                    ")"
                )
            )

        # 6. SQLite FTS5 full-text search index for archives
        if "archives" in tables:
            try:
                conn.execute(
                    text(
                        "CREATE VIRTUAL TABLE IF NOT EXISTS archives_fts "
                        "USING fts5(archive_id UNINDEXED, content, tokenize='trigram')"
                    )
                )
                conn.execute(text("DELETE FROM archives_fts"))
                conn.execute(
                    text(
                        "INSERT INTO archives_fts (archive_id, content) "
                        "SELECT id, COALESCE(content, '') FROM archives"
                    )
                )
            except Exception:
                logger.warning("SQLite FTS5 initialization skipped; falling back to ILIKE", exc_info=True)
