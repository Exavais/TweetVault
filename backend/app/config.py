import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"
SERVE_FRONTEND = os.getenv("SERVE_FRONTEND", "1").strip().lower() not in ("0", "false", "no")

_raw_data_dir = os.getenv("TWEETVAULT_DATA_DIR", "").strip()
DATA_DIR = Path(_raw_data_dir).expanduser().resolve() if _raw_data_dir else BACKEND_DIR
STORAGE_DIR = DATA_DIR / "storage"
MEDIA_DIR = STORAGE_DIR / "media"
AVATAR_DIR = STORAGE_DIR / "avatars"
THUMBNAIL_DIR = STORAGE_DIR / "thumbnails"

DEFAULT_DB_PATH = DATA_DIR / "tweetvault.db"
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{DEFAULT_DB_PATH.as_posix()}")

MAX_MEDIA_PER_ARCHIVE = int(os.getenv("MAX_MEDIA_PER_ARCHIVE", "20"))
MAX_IMAGE_SIZE = int(os.getenv("MAX_IMAGE_SIZE", str(20 * 1024 * 1024)))   # 20 MB
MAX_VIDEO_SIZE = int(os.getenv("MAX_VIDEO_SIZE", str(200 * 1024 * 1024)))  # 200 MB
MAX_AVATAR_SIZE = int(os.getenv("MAX_AVATAR_SIZE", str(10 * 1024 * 1024))) # 10 MB

ALLOWED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}
ALLOWED_VIDEO_EXTENSIONS = {".mp4", ".webm", ".mov", ".m4v"}

REMOTE_FETCH_TIMEOUT = int(os.getenv("REMOTE_FETCH_TIMEOUT", "20"))
PREFER_IPV4 = os.getenv("TWEETVAULT_PREFER_IPV4", "1").strip().lower() not in (
    "0",
    "false",
    "no",
)
MEDIA_DOWNLOAD_CONCURRENCY = max(
    1, min(8, int(os.getenv("TWEETVAULT_MEDIA_CONCURRENCY", "4")))
)
TWEETVAULT_PROXY = (
    os.getenv("TWEETVAULT_PROXY")
    or os.getenv("HTTPS_PROXY")
    or os.getenv("https_proxy")
    or os.getenv("HTTP_PROXY")
    or os.getenv("http_proxy")
    or None
)
ALLOWED_PREVIEW_PROXY_HOSTS = frozenset(
    {
        "pbs.twimg.com",
        "abs.twimg.com",
        "video.twimg.com",
    }
)

_raw_origins = os.getenv(
    "CORS_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173",
)
CORS_ORIGINS = [origin.strip() for origin in _raw_origins.split(",") if origin.strip()]
ALLOW_EXTENSION_CORS = os.getenv("ALLOW_EXTENSION_CORS", "1").strip().lower() not in (
    "0",
    "false",
    "no",
)
EXTENSION_CORS_REGEX = r"^chrome-extension://[a-z]{32}$" if ALLOW_EXTENSION_CORS else None


def ensure_storage_dirs() -> None:
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    AVATAR_DIR.mkdir(parents=True, exist_ok=True)
    THUMBNAIL_DIR.mkdir(parents=True, exist_ok=True)
