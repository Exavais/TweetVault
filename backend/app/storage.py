from collections import OrderedDict
import hashlib
import logging
import mimetypes
import re
import shutil
import struct
import subprocess
import threading
import time
import urllib.parse
import uuid
from dataclasses import dataclass
from pathlib import Path

from fastapi import UploadFile

from .config import (
    ALLOWED_IMAGE_EXTENSIONS,
    ALLOWED_PREVIEW_PROXY_HOSTS,
    ALLOWED_VIDEO_EXTENSIONS,
    AVATAR_DIR,
    BACKEND_DIR,
    MAX_AVATAR_SIZE,
    MAX_IMAGE_SIZE,
    MAX_VIDEO_SIZE,
    MEDIA_DIR,
    REMOTE_FETCH_TIMEOUT,
    STORAGE_DIR,
    THUMBNAIL_DIR,
    ensure_storage_dirs,
)
from .http_client import UnsafeURLError, fetch_url_bytes, stream_url

logger = logging.getLogger(__name__)

ensure_storage_dirs()

UNSAFE_FILENAME_RE = re.compile(r"[^\w.\-\u4e00-\u9fff]+")

MIME_TO_EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
    "video/x-m4v": ".m4v",
}


class StorageValidationError(ValueError):
    """Raised when an uploaded or downloaded file violates type/size rules."""


@dataclass
class SavedMediaInfo:
    filename: str
    file_path: str
    thumbnail_path: str | None
    media_type: str
    size: int
    width: int | None
    height: int | None
    sha256: str | None = None


def sanitize_filename(raw_name: str | None, fallback_ext: str = "") -> str:
    base = Path(raw_name or "file").name
    stem = UNSAFE_FILENAME_RE.sub("_", Path(base).stem).strip("._") or "file"
    ext = Path(base).suffix.lower()
    if not ext and fallback_ext:
        ext = fallback_ext
    ext = re.sub(r"[^a-z0-9.]", "", ext)
    return f"{stem[:80]}{ext}"


def _detect_from_magic(header: bytes) -> tuple[str, str] | None:
    if len(header) >= 8 and header[:8] == b"\x89PNG\r\n\x1a\n":
        return "image", ".png"
    if len(header) >= 3 and header[:3] == b"\xff\xd8\xff":
        return "image", ".jpg"
    if len(header) >= 6 and header[:6] in (b"GIF87a", b"GIF89a"):
        return "image", ".gif"
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return "image", ".webp"
    if len(header) >= 12 and header[4:8] == b"ftyp":
        brand = header[8:12]
        if brand == b"qt  ":
            return "video", ".mov"
        return "video", ".mp4"
    if len(header) >= 4 and header[:4] == b"\x1a\x45\xdf\xa3":
        return "video", ".webm"
    return None


def detect_media_type(
    filename: str | None,
    content_type: str | None,
    header: bytes = b"",
) -> tuple[str, str]:
    """Reliably classify uploaded file as ('image'|'video', extension)."""
    magic = _detect_from_magic(header)
    if magic:
        return magic

    ext = Path(filename or "").suffix.lower()
    if ext in ALLOWED_IMAGE_EXTENSIONS:
        return "image", ext
    if ext in ALLOWED_VIDEO_EXTENSIONS:
        return "video", ext

    ct = (content_type or "").split(";")[0].strip().lower()
    if ct in MIME_TO_EXT:
        inferred_ext = MIME_TO_EXT[ct]
        kind = "video" if ct.startswith("video/") else "image"
        return kind, inferred_ext

    guessed, _ = mimetypes.guess_type(filename or "")
    if guessed in MIME_TO_EXT:
        inferred_ext = MIME_TO_EXT[guessed]
        kind = "video" if guessed.startswith("video/") else "image"
        return kind, inferred_ext

    raise StorageValidationError(
        f"Unsupported media format (filename={filename!r}, content_type={content_type!r}). "
        "Allowed images: jpg, png, gif, webp; allowed videos: mp4, webm, mov, m4v."
    )


def get_image_dimensions(path: Path) -> tuple[int | None, int | None]:
    """Read image width and height from file headers without external dependencies."""
    try:
        with path.open("rb") as f:
            head = f.read(32)
            if len(head) < 10:
                return None, None

            # PNG
            if head[:8] == b"\x89PNG\r\n\x1a\n" and len(head) >= 24:
                w, h = struct.unpack(">II", head[16:24])
                return int(w), int(h)

            # GIF
            if head[:6] in (b"GIF87a", b"GIF89a"):
                w, h = struct.unpack("<HH", head[6:10])
                return int(w), int(h)

            # WEBP
            if head[:4] == b"RIFF" and head[8:12] == b"WEBP" and len(head) >= 30:
                chunk = head[12:16]
                if chunk == b"VP8X":
                    w = 1 + int.from_bytes(head[24:27], "little")
                    h = 1 + int.from_bytes(head[27:30], "little")
                    return w, h
                if chunk == b"VP8 ":
                    w, h = struct.unpack("<HH", head[26:30])
                    return w & 0x3FFF, h & 0x3FFF
                if chunk == b"VP8L":
                    bits = struct.unpack("<I", head[21:25])[0]
                    w = (bits & 0x3FFF) + 1
                    h = ((bits >> 14) & 0x3FFF) + 1
                    return w, h

            # JPEG
            if head[:2] == b"\xff\xd8":
                f.seek(2)
                while True:
                    marker_start = f.read(1)
                    if not marker_start:
                        break
                    if marker_start != b"\xff":
                        continue
                    marker = f.read(1)
                    while marker == b"\xff":
                        marker = f.read(1)
                    if not marker:
                        break
                    code = marker[0]
                    if code in (0xD8, 0xD9, 0x01) or (0xD0 <= code <= 0xD7):
                        continue
                    seg_len_bytes = f.read(2)
                    if len(seg_len_bytes) < 2:
                        break
                    seg_len = struct.unpack(">H", seg_len_bytes)[0]
                    if code in (
                        0xC0, 0xC1, 0xC2, 0xC3,
                        0xC5, 0xC6, 0xC7,
                        0xC9, 0xCA, 0xCB,
                        0xCD, 0xCE, 0xCF,
                    ):
                        sof = f.read(5)
                        if len(sof) == 5:
                            h, w = struct.unpack(">HH", sof[1:5])
                            return int(w), int(h)
                        break
                    f.seek(max(0, seg_len - 2), 1)
    except Exception:
        logger.debug("Failed to read image dimensions for %s", path, exc_info=True)
    return None, None


def _find_ffmpeg() -> str | None:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def generate_video_thumbnail(video_path: Path) -> tuple[str | None, int | None, int | None]:
    """Extract a JPEG thumbnail frame from a video using FFmpeg if available."""
    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        logger.warning("FFmpeg not found; skipping thumbnail generation for %s", video_path.name)
        return None, None, None

    ensure_storage_dirs()
    thumb_name = f"{video_path.stem}.jpg"
    thumb_path = THUMBNAIL_DIR / thumb_name

    for seek_pos in ("00:00:01", "00:00:00"):
        try:
            result = subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-ss",
                    seek_pos,
                    "-i",
                    str(video_path),
                    "-vframes",
                    "1",
                    "-q:v",
                    "2",
                    str(thumb_path),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                timeout=30,
                check=False,
            )
            if result.returncode == 0 and thumb_path.exists() and thumb_path.stat().st_size > 0:
                w, h = get_image_dimensions(thumb_path)
                rel = thumb_path.relative_to(BACKEND_DIR).as_posix()
                return rel, w, h
        except Exception:
            logger.warning("FFmpeg thumbnail extraction failed for %s", video_path.name, exc_info=True)
            break

    if thumb_path.exists():
        thumb_path.unlink(missing_ok=True)
    return None, None, None


def _write_stream_checked(
    read_chunk,
    dest_path: Path,
    max_size: int,
    initial_chunk: bytes = b"",
) -> int:
    total = 0
    try:
        with dest_path.open("wb") as out:
            if initial_chunk:
                total += len(initial_chunk)
                if total > max_size:
                    raise StorageValidationError(f"File exceeds maximum size of {max_size} bytes")
                out.write(initial_chunk)
            while True:
                chunk = read_chunk(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_size:
                    raise StorageValidationError(f"File exceeds maximum size of {max_size} bytes")
                out.write(chunk)
    except Exception:
        dest_path.unlink(missing_ok=True)
        raise

    if total == 0:
        dest_path.unlink(missing_ok=True)
        raise StorageValidationError("Uploaded file is empty")
    return total


def save_media_upload(file: UploadFile) -> SavedMediaInfo:
    ensure_storage_dirs()
    file.file.seek(0)
    header = file.file.read(65536)
    if not header:
        raise StorageValidationError("Uploaded file is empty")

    media_type, ext = detect_media_type(file.filename, file.content_type, header)
    max_size = MAX_VIDEO_SIZE if media_type == "video" else MAX_IMAGE_SIZE

    clean_name = sanitize_filename(file.filename, fallback_ext=ext)
    if not Path(clean_name).suffix:
        clean_name = f"{clean_name}{ext}"

    stored_name = f"{uuid.uuid4().hex[:12]}_{clean_name}"
    dest_path = MEDIA_DIR / stored_name

    size = _write_stream_checked(file.file.read, dest_path, max_size, initial_chunk=header)
    rel_path = dest_path.relative_to(BACKEND_DIR).as_posix()

    width: int | None = None
    height: int | None = None
    thumbnail_path: str | None = None

    if media_type == "image":
        width, height = get_image_dimensions(dest_path)
    elif media_type == "video":
        thumbnail_path, width, height = generate_video_thumbnail(dest_path)

    return SavedMediaInfo(
        filename=clean_name,
        file_path=rel_path,
        thumbnail_path=thumbnail_path,
        media_type=media_type,
        size=size,
        width=width,
        height=height,
        sha256=file_sha256(dest_path),
    )


def save_avatar_upload(file: UploadFile, user_id: int) -> str:
    ensure_storage_dirs()
    file.file.seek(0)
    header = file.file.read(65536)
    if not header:
        raise StorageValidationError("Uploaded avatar is empty")

    media_type, ext = detect_media_type(file.filename, file.content_type, header)
    if media_type != "image":
        raise StorageValidationError("Avatar must be an image file (jpg, png, gif, webp)")

    stored_name = f"user_{user_id}_{uuid.uuid4().hex[:8]}{ext}"
    dest_path = AVATAR_DIR / stored_name
    _write_stream_checked(file.file.read, dest_path, MAX_AVATAR_SIZE, initial_chunk=header)
    return dest_path.relative_to(BACKEND_DIR).as_posix()


PREVIEW_CACHE_MAX_ITEMS = 64
PREVIEW_CACHE_TTL_SECONDS = 300.0
_PREVIEW_CACHE_LOCK = threading.Lock()
_PREVIEW_CACHE: OrderedDict[str, tuple[float, bytes, str]] = OrderedDict()


def file_sha256(path: Path) -> str | None:
    try:
        h = hashlib.sha256()
        with path.open("rb") as f:
            while True:
                chunk = f.read(65536)
                if not chunk:
                    break
                h.update(chunk)
        return h.hexdigest()
    except Exception:
        return None


def storage_file_exists(rel_path: str | None) -> bool:
    if not rel_path:
        return False
    try:
        target = (BACKEND_DIR / rel_path).resolve()
        storage_root = STORAGE_DIR.resolve()
        return storage_root in target.parents and target.is_file()
    except Exception:
        return False


def storage_file_sha256(rel_path: str | None) -> str | None:
    if not storage_file_exists(rel_path):
        return None
    assert rel_path is not None
    return file_sha256((BACKEND_DIR / rel_path).resolve())


def _to_preview_thumbnail_url(raw_url: str) -> str:
    """For X media CDN images, request the lightweight 'small' variant for fast import preview."""
    parsed = urllib.parse.urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    if host == "pbs.twimg.com" and parsed.path.startswith("/media/"):
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=False)
        qs["name"] = ["small"]
        new_query = urllib.parse.urlencode(qs, doseq=True)
        return urllib.parse.urlunparse(parsed._replace(query=new_query))
    return raw_url


def _download_thumbnail_fallback(url: str, video_stem: str) -> tuple[str | None, int | None, int | None]:
    """Download a remote thumbnail image when FFmpeg frame extraction fails."""
    try:
        with stream_url(url, timeout=REMOTE_FETCH_TIMEOUT) as (_status, headers, final_url, read_chunk):
            content_type = headers.get("content-type")
            parsed_final = urllib.parse.urlparse(final_url)
            raw_name = Path(urllib.parse.unquote(parsed_final.path)).name or "thumb.jpg"
            header = read_chunk(65536)
            if not header:
                return None, None, None
            media_type, ext = detect_media_type(raw_name, content_type, header)
            if media_type != "image":
                return None, None, None
            dest_path = THUMBNAIL_DIR / f"{video_stem}{ext}"
            _write_stream_checked(read_chunk, dest_path, MAX_IMAGE_SIZE, initial_chunk=header)
        w, h = get_image_dimensions(dest_path)
        return dest_path.relative_to(BACKEND_DIR).as_posix(), w, h
    except Exception:
        logger.warning("Fallback thumbnail download failed for %s", url, exc_info=True)
        return None, None, None


def fetch_preview_image(url: str) -> tuple[bytes, str]:
    """SSRF-safe, cached, IPv4-first image fetcher strictly limited to X/Twitter CDN hosts."""
    cleaned = (url or "").strip()
    target_url = _to_preview_thumbnail_url(cleaned)
    now = time.monotonic()

    with _PREVIEW_CACHE_LOCK:
        cached = _PREVIEW_CACHE.get(target_url)
        if cached is not None:
            ts, cached_bytes, cached_mime = cached
            if now - ts <= PREVIEW_CACHE_TTL_SECONDS:
                _PREVIEW_CACHE.move_to_end(target_url)
                return cached_bytes, cached_mime
            del _PREVIEW_CACHE[target_url]

    try:
        res = fetch_url_bytes(
            target_url,
            headers={"Accept": "image/*"},
            timeout=REMOTE_FETCH_TIMEOUT,
            max_bytes=MAX_AVATAR_SIZE,
            allowed_hosts=ALLOWED_PREVIEW_PROXY_HOSTS,
            require_https=True,
        )
    except UnsafeURLError as exc:
        raise StorageValidationError(str(exc)) from exc
    except ValueError as exc:
        raise StorageValidationError(str(exc)) from exc

    data = res.body
    if not data:
        raise StorageValidationError("Preview image is empty")

    content_type = (res.headers.get("content-type") or "").split(";")[0].strip().lower()
    parsed = urllib.parse.urlparse(res.final_url)
    media_type, ext = detect_media_type(Path(parsed.path).name, content_type, data[:65536])
    if media_type != "image":
        raise StorageValidationError("Preview proxy only serves image files")

    ext_to_mime = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".gif": "image/gif",
        ".webp": "image/webp",
    }
    mime = ext_to_mime.get(ext, content_type or "image/jpeg")

    with _PREVIEW_CACHE_LOCK:
        _PREVIEW_CACHE[target_url] = (now, data, mime)
        _PREVIEW_CACHE.move_to_end(target_url)
        while len(_PREVIEW_CACHE) > PREVIEW_CACHE_MAX_ITEMS:
            _PREVIEW_CACHE.popitem(last=False)

    return data, mime


def download_remote_file(
    url: str,
    *,
    is_avatar: bool = False,
    user_id: int | None = None,
    fallback_thumbnail_url: str | None = None,
) -> SavedMediaInfo:
    """Download a remote image/video or avatar locally with IPv4-first pooling and SSRF validation."""
    ensure_storage_dirs()
    try:
        with stream_url(url, timeout=REMOTE_FETCH_TIMEOUT) as (_status, headers, final_url, read_chunk):
            content_type = headers.get("content-type")
            parsed_final = urllib.parse.urlparse(final_url)
            raw_name = Path(urllib.parse.unquote(parsed_final.path)).name or "remote_file"
            header = read_chunk(65536)
            if not header:
                raise StorageValidationError("Remote file is empty")

            media_type, ext = detect_media_type(raw_name, content_type, header)
            if is_avatar and media_type != "image":
                raise StorageValidationError("Avatar URL must point to an image")

            if is_avatar:
                max_size = MAX_AVATAR_SIZE
                target_dir = AVATAR_DIR
                stored_name = f"user_{user_id or 'import'}_{uuid.uuid4().hex[:8]}{ext}"
                clean_name = stored_name
            else:
                max_size = MAX_VIDEO_SIZE if media_type == "video" else MAX_IMAGE_SIZE
                target_dir = MEDIA_DIR
                clean_name = sanitize_filename(raw_name, fallback_ext=ext)
                if not Path(clean_name).suffix:
                    clean_name = f"{clean_name}{ext}"
                stored_name = f"{uuid.uuid4().hex[:12]}_{clean_name}"

            dest_path = target_dir / stored_name
            size = _write_stream_checked(read_chunk, dest_path, max_size, initial_chunk=header)
    except UnsafeURLError as exc:
        raise StorageValidationError(str(exc)) from exc

    rel_path = dest_path.relative_to(BACKEND_DIR).as_posix()
    width: int | None = None
    height: int | None = None
    thumbnail_path: str | None = None

    if media_type == "image":
        width, height = get_image_dimensions(dest_path)
    elif media_type == "video":
        thumbnail_path, width, height = generate_video_thumbnail(dest_path)
        if thumbnail_path is None and fallback_thumbnail_url:
            thumbnail_path, fb_w, fb_h = _download_thumbnail_fallback(
                fallback_thumbnail_url, dest_path.stem
            )
            width = width or fb_w
            height = height or fb_h

    return SavedMediaInfo(
        filename=clean_name,
        file_path=rel_path,
        thumbnail_path=thumbnail_path,
        media_type=media_type,
        size=size,
        width=width,
        height=height,
        sha256=file_sha256(dest_path),
    )


def delete_storage_file(rel_path: str | None) -> None:
    if not rel_path:
        return
    try:
        target = (BACKEND_DIR / rel_path).resolve()
        storage_root = STORAGE_DIR.resolve()
        if storage_root in target.parents and target.is_file():
            target.unlink(missing_ok=True)
    except Exception:
        logger.warning("Failed to delete storage file %s", rel_path, exc_info=True)
