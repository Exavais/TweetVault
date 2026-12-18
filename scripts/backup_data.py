"""Cross-platform crash-consistent SQLite + storage backup utility for TweetVault."""

import datetime
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tarfile
import tempfile


def main() -> int:
    root_dir = Path(__file__).resolve().parent.parent
    backend_dir = root_dir / "backend"
    raw_data_dir = os.getenv("TWEETVAULT_DATA_DIR", "").strip()
    data_dir = Path(raw_data_dir).expanduser().resolve() if raw_data_dir else backend_dir

    out_dir = Path(sys.argv[1]).expanduser().resolve() if len(sys.argv) > 1 else (data_dir / "backups")
    out_dir.mkdir(parents=True, exist_ok=True)

    db_path = data_dir / "tweetvault.db"
    storage_dir = data_dir / "storage"
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d-%H%M%S")
    archive_path = out_dir / f"tweetvault-backup-{stamp}.tar.gz"

    tmp_dir = Path(tempfile.mkdtemp(prefix="tweetvault_backup_"))
    try:
        snap_path = tmp_dir / "tweetvault.db"
        if db_path.is_file():
            src = sqlite3.connect(str(db_path))
            dst = sqlite3.connect(str(snap_path))
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
        else:
            print(f"Warning: database not found at {db_path}", file=sys.stderr)

        with tarfile.open(archive_path, "w:gz") as tf:
            if snap_path.is_file():
                tf.add(snap_path, arcname="tweetvault.db")
            if storage_dir.is_dir():
                tf.add(storage_dir, arcname="storage")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    size_mb = archive_path.stat().st_size / (1024 * 1024)
    print(f"Backup created: {archive_path} ({size_mb:.2f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
