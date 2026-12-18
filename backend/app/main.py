from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import logging

from fastapi import Body, Depends, FastAPI, File, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session

from . import crud, storage as storage_mod
from .config import (
    CORS_ORIGINS,
    DATA_DIR,
    EXTENSION_CORS_REGEX,
    FRONTEND_DIST_DIR,
    MAX_MEDIA_PER_ARCHIVE,
    MEDIA_DOWNLOAD_CONCURRENCY,
    SERVE_FRONTEND,
    STORAGE_DIR,
    ensure_storage_dirs,
)
from .database import Base, engine, get_db
from .migrations import extract_tweet_id, run_startup_migrations
from .models import Media
from .schemas import (
    ArchiveCreate,
    ArchiveImport,
    ArchiveResponse,
    ArchiveUpdate,
    BackupRestoreResponse,
    CommentCreate,
    CommentHistoryResponse,
    CommentResponse,
    CommentUpdate,
    GalleryMediaItem,
    ImportFromUrlRequest,
    ImportMediaItem,
    MediaResponse,
    MediaSpoilerUpdate,
    PreviewMediaItem,
    StorageAuditResponse,
    StorageCleanupResponse,
    StorageOrphanFile,
    TagCreate,
    TagResponse,
    TagStatsResponse,
    TagUpdate,
    TweetPreviewRequest,
    TweetPreviewResponse,
    UserCreate,
    UserProfileHistoryResponse,
    UserResponse,
    UserStatsResponse,
    UserUpdate,
)
from .storage import (
    StorageValidationError,
    delete_storage_file,
    download_remote_file,
    fetch_preview_image,
    save_avatar_upload,
    save_media_upload,
    storage_file_exists,
    storage_file_sha256,
)
from .tweet_parser import (
    TweetNotFoundError,
    TweetParserError,
    TweetURLValidationError,
    fetch_tweet_metadata,
    parse_tweet_url,
)

logger = logging.getLogger(__name__)


def init_app_db() -> None:
    ensure_storage_dirs()
    Base.metadata.create_all(bind=engine)
    run_startup_migrations(engine)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_app_db()
    yield


init_app_db()

app = FastAPI(
    title="TweetVault API",
    version="0.2.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_origin_regex=EXTENSION_CORS_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Total-Count", "Content-Disposition"],
)

app.mount(
    "/storage",
    StaticFiles(directory=str(STORAGE_DIR)),
    name="storage",
)


@app.get("/")
def root():
    if SERVE_FRONTEND and (FRONTEND_DIST_DIR / "index.html").is_file():
        return FileResponse(FRONTEND_DIST_DIR / "index.html")
    return {"status": "running", "service": "TweetVault API", "version": "0.2.0"}


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "data_dir": str(DATA_DIR),
        "serving_frontend": bool(
            SERVE_FRONTEND and (FRONTEND_DIST_DIR / "index.html").is_file()
        ),
    }


# ---- Users ----


@app.post("/api/users", response_model=UserResponse)
def create_user(payload: UserCreate, db: Session = Depends(get_db)):
    try:
        return crud.create_user(
            db,
            twitter_id=payload.twitter_id,
            username=payload.username,
            display_name=payload.display_name,
        )
    except crud.DuplicateUserError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/api/users", response_model=list[UserResponse])
def list_users(db: Session = Depends(get_db)):
    return crud.list_users(db)


@app.get("/api/users/stats", response_model=list[UserStatsResponse])
def list_user_stats(db: Session = Depends(get_db)):
    return crud.list_users_with_stats(db)


@app.get("/api/users/{user_id}", response_model=UserResponse)
def get_user(user_id: int, db: Session = Depends(get_db)):
    user = crud.get_user(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    return user


@app.get("/api/users/{user_id}/history", response_model=list[UserProfileHistoryResponse])
def get_user_history(user_id: int, db: Session = Depends(get_db)):
    if crud.get_user(db, user_id) is None:
        raise HTTPException(status_code=404, detail="User not found")
    return crud.get_user_profile_history(db, user_id)


@app.patch("/api/users/{user_id}", response_model=UserResponse)
def update_user(user_id: int, payload: UserUpdate, db: Session = Depends(get_db)):
    user = crud.update_user(
        db,
        user_id,
        username=payload.username,
        display_name=payload.display_name,
    )
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    return user


@app.post("/api/users/{user_id}/avatar/upload", response_model=UserResponse)
def upload_avatar(
    user_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    user = crud.get_user(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")

    try:
        new_path = save_avatar_upload(file, user_id)
    except StorageValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    crud.record_user_profile_snapshot_in_tx(db, user)
    user.avatar_path = new_path
    user.avatar_source_url = None
    try:
        db.flush()
        crud.record_user_profile_snapshot_in_tx(db, user)
        db.commit()
        db.refresh(user)
    except Exception:
        db.rollback()
        delete_storage_file(new_path)
        raise

    return user


# ---- Archives ----


def _prepare_avatar_plan(
    db: Session,
    twitter_id: str,
    avatar_url: str | None,
) -> tuple[str | None, str | None, str | None]:
    """Return (reusable_avatar_path, existing_avatar_path, existing_avatar_hash) on main thread."""
    if not avatar_url:
        return None, None, None
    existing_user = crud.get_user_by_twitter_id(db, twitter_id)
    if existing_user is None:
        return None, None, None

    reusable = crud.find_reusable_avatar_path(db, existing_user, avatar_url)
    if reusable:
        return reusable, existing_user.avatar_path, None

    if existing_user.avatar_path and storage_file_exists(existing_user.avatar_path):
        existing_hash = storage_file_sha256(existing_user.avatar_path)
        return None, existing_user.avatar_path, existing_hash

    return None, None, None


def _dedupe_downloaded_avatar(
    downloaded_path: str,
    existing_avatar_path: str | None,
    existing_avatar_hash: str | None,
) -> tuple[str, bool]:
    """Return (final_avatar_path, is_newly_kept_file). Deletes redundant identical avatar downloads."""
    if existing_avatar_path and existing_avatar_hash:
        new_hash = storage_file_sha256(downloaded_path)
        if new_hash and new_hash == existing_avatar_hash:
            delete_storage_file(downloaded_path)
            return existing_avatar_path, False
    return downloaded_path, True


@app.post("/api/archives", response_model=ArchiveResponse)
def create_archive(payload: ArchiveCreate, db: Session = Depends(get_db)):
    resolved_tweet_id = payload.tweet_id or extract_tweet_id(payload.url)
    existing = crud.find_existing_archive(db, url=payload.url, tweet_id=resolved_tweet_id)
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Tweet is already archived",
                "existing_archive_id": existing.id,
            },
        )

    reusable_avatar, existing_avatar_path, existing_avatar_hash = _prepare_avatar_plan(
        db, payload.twitter_id, payload.avatar_url
    )
    final_avatar_path: str | None = reusable_avatar
    newly_saved_avatar: str | None = None

    if payload.avatar_url and not reusable_avatar:
        try:
            info = download_remote_file(payload.avatar_url, is_avatar=True)
            final_avatar_path, kept_new = _dedupe_downloaded_avatar(
                info.file_path, existing_avatar_path, existing_avatar_hash
            )
            if kept_new:
                newly_saved_avatar = final_avatar_path
        except Exception as exc:
            logger.warning("Failed to download avatar from %s: %s", payload.avatar_url, exc)

    try:
        return crud.create_archive_with_user(
            db,
            url=payload.url,
            tweet_id=resolved_tweet_id,
            twitter_id=payload.twitter_id,
            username=payload.username,
            display_name=payload.display_name,
            content=payload.content,
            tweet_created_at=payload.tweet_created_at,
            avatar_path=final_avatar_path,
            avatar_source_url=payload.avatar_url if final_avatar_path else None,
        )
    except crud.DuplicateArchiveError as exc:
        if newly_saved_avatar:
            delete_storage_file(newly_saved_avatar)
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Tweet is already archived",
                "existing_archive_id": exc.existing.id,
            },
        ) from exc
    except Exception:
        if newly_saved_avatar:
            delete_storage_file(newly_saved_avatar)
        raise


@app.post("/api/import/preview", response_model=TweetPreviewResponse)
def preview_tweet_import(payload: TweetPreviewRequest, db: Session = Depends(get_db)):
    try:
        canonical_url, _username_hint, tweet_id = parse_tweet_url(payload.url)
    except TweetURLValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    existing = crud.find_existing_archive(db, url=canonical_url, tweet_id=tweet_id)
    if existing is not None:
        return TweetPreviewResponse(
            url=existing.url,
            tweet_id=existing.tweet_id or tweet_id,
            already_archived=True,
            existing_archive_id=existing.id,
            twitter_id=existing.user.twitter_id,
            username=existing.user.username,
            display_name=existing.user.display_name,
            avatar_url=existing.user.avatar_path,
            content=existing.content,
            tweet_created_at=existing.tweet_created_at,
            possibly_sensitive=any(m.spoiler for m in existing.media),
            media=[
                PreviewMediaItem(
                    url=m.file_path,
                    thumbnail_url=m.thumbnail_path or m.file_path,
                    media_type=m.media_type,
                    width=m.width,
                    height=m.height,
                    spoiler=m.spoiler,
                )
                for m in existing.media
            ],
            parser_source="local_archive",
        )

    try:
        parsed = fetch_tweet_metadata(payload.url)
    except TweetURLValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except TweetNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except TweetParserError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return TweetPreviewResponse(
        url=parsed.url,
        tweet_id=parsed.tweet_id,
        already_archived=False,
        existing_archive_id=None,
        twitter_id=parsed.twitter_id,
        username=parsed.username,
        display_name=parsed.display_name,
        avatar_url=parsed.avatar_url,
        content=parsed.content,
        tweet_created_at=parsed.tweet_created_at,
        possibly_sensitive=parsed.possibly_sensitive,
        media=[
            PreviewMediaItem(
                url=m.url,
                thumbnail_url=m.thumbnail_url,
                media_type=m.media_type,
                width=m.width,
                height=m.height,
                spoiler=m.spoiler,
            )
            for m in parsed.media
        ],
        parser_source=parsed.parser_source,
    )


@app.get("/api/import/media-proxy")
def proxy_import_preview_media(url: str = Query(..., min_length=1)):
    try:
        data, content_type = fetch_preview_image(url)
    except StorageValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to fetch preview image: {exc}") from exc

    return Response(
        content=data,
        media_type=content_type,
        headers={"Cache-Control": "private, max-age=600"},
    )


@app.post("/api/archives/import", response_model=ArchiveResponse)
def import_archive(payload: ArchiveImport, db: Session = Depends(get_db)):
    if len(payload.media) > MAX_MEDIA_PER_ARCHIVE:
        raise HTTPException(
            status_code=400,
            detail=f"An archive can contain at most {MAX_MEDIA_PER_ARCHIVE} media items",
        )

    resolved_tweet_id = payload.tweet_id or extract_tweet_id(payload.url)
    existing = crud.find_existing_archive(db, url=payload.url, tweet_id=resolved_tweet_id)
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Tweet is already archived",
                "existing_archive_id": existing.id,
            },
        )

    reusable_avatar, existing_avatar_path, existing_avatar_hash = _prepare_avatar_plan(
        db, payload.twitter_id, payload.avatar_url
    )
    need_avatar_download = bool(payload.avatar_url and not reusable_avatar)

    saved_files: list[str] = []
    final_avatar_path: str | None = reusable_avatar
    media_records: list[dict] = []

    if need_avatar_download or payload.media:
        worker_count = min(
            MEDIA_DOWNLOAD_CONCURRENCY,
            (1 if need_avatar_download else 0) + len(payload.media),
        )
        media_results: list[dict | None] = [None] * len(payload.media)
        download_error: Exception | None = None

        with ThreadPoolExecutor(max_workers=max(1, worker_count)) as pool:
            avatar_future = (
                pool.submit(download_remote_file, payload.avatar_url, is_avatar=True)
                if need_avatar_download and payload.avatar_url
                else None
            )
            media_futures = [
                (
                    idx,
                    item,
                    pool.submit(
                        download_remote_file,
                        item.url,
                        is_avatar=False,
                        fallback_thumbnail_url=item.thumbnail_url,
                    ),
                )
                for idx, item in enumerate(payload.media)
            ]

            if avatar_future is not None:
                try:
                    av_info = avatar_future.result()
                    final_avatar_path, kept_new = _dedupe_downloaded_avatar(
                        av_info.file_path, existing_avatar_path, existing_avatar_hash
                    )
                    if kept_new:
                        saved_files.append(final_avatar_path)
                except Exception as exc:
                    logger.warning("Import avatar download failed (%s): %s", payload.avatar_url, exc)

            for idx, item, fut in media_futures:
                try:
                    info = fut.result()
                    saved_files.append(info.file_path)
                    if info.thumbnail_path:
                        saved_files.append(info.thumbnail_path)
                    media_results[idx] = {
                        "filename": info.filename,
                        "file_path": info.file_path,
                        "thumbnail_path": info.thumbnail_path,
                        "media_type": info.media_type,
                        "width": info.width,
                        "height": info.height,
                        "size": info.size,
                        "sha256": info.sha256,
                        "spoiler": item.spoiler,
                    }
                except Exception as exc:
                    if download_error is None:
                        download_error = exc

        if download_error is not None:
            for path in saved_files:
                delete_storage_file(path)
            raise HTTPException(
                status_code=400,
                detail=f"Media download failed: {download_error}",
            ) from download_error

        media_records = [rec for rec in media_results if rec is not None]

    try:
        archive = crud.create_archive_with_user(
            db,
            url=payload.url,
            tweet_id=resolved_tweet_id,
            twitter_id=payload.twitter_id,
            username=payload.username,
            display_name=payload.display_name,
            content=payload.content,
            tweet_created_at=payload.tweet_created_at,
            avatar_path=final_avatar_path,
            avatar_source_url=payload.avatar_url if final_avatar_path else None,
            tag_names=payload.tags,
            comment_texts=payload.comments,
            media_records=media_records,
            is_favorite=payload.is_favorite,
            is_pinned=payload.is_pinned,
        )
    except crud.DuplicateArchiveError as exc:
        for path in saved_files:
            delete_storage_file(path)
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Tweet is already archived",
                "existing_archive_id": exc.existing.id,
            },
        ) from exc
    except Exception:
        for path in saved_files:
            delete_storage_file(path)
        raise

    return archive


@app.post("/api/import/from-url", response_model=ArchiveResponse)
def import_archive_from_url(payload: ImportFromUrlRequest, db: Session = Depends(get_db)):
    """One-step parse + download + save for batch URL import queues."""
    try:
        canonical_url, _username_hint, tweet_id = parse_tweet_url(payload.url)
    except TweetURLValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    existing = crud.find_existing_archive(db, url=canonical_url, tweet_id=tweet_id)
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Tweet is already archived",
                "existing_archive_id": existing.id,
            },
        )

    try:
        parsed = fetch_tweet_metadata(payload.url)
    except TweetURLValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except TweetNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except TweetParserError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    import_payload = ArchiveImport(
        url=parsed.url,
        tweet_id=parsed.tweet_id,
        twitter_id=parsed.twitter_id,
        username=parsed.username,
        display_name=parsed.display_name,
        avatar_url=parsed.avatar_url,
        content=parsed.content,
        tweet_created_at=parsed.tweet_created_at,
        tags=payload.tags,
        comments=payload.comments,
        media=[
            ImportMediaItem(
                url=m.url,
                spoiler=payload.spoiler,
                thumbnail_url=m.thumbnail_url,
            )
            for m in parsed.media[:MAX_MEDIA_PER_ARCHIVE]
        ],
    )
    return import_archive(import_payload, db)


@app.get("/api/archives", response_model=list[ArchiveResponse])
def list_archives(db: Session = Depends(get_db)):
    return crud.get_archives(db)


@app.get("/api/archives/lookup")
def lookup_archive(
    tweet_id: str | None = None,
    url: str | None = None,
    db: Session = Depends(get_db),
):
    """Local-only duplicate check by tweet_id or URL (never makes outbound network requests)."""
    cleaned_tid = (tweet_id or "").strip() or extract_tweet_id(url)
    cleaned_url = (url or "").strip()
    if not cleaned_tid and not cleaned_url:
        raise HTTPException(status_code=400, detail="Provide tweet_id or url")
    existing = crud.find_existing_archive(
        db,
        url=cleaned_url or f"__unused__{cleaned_tid}",
        tweet_id=cleaned_tid,
    )
    if existing is None:
        return {"exists": False, "archive_id": None}
    return {"exists": True, "archive_id": existing.id}


@app.get("/api/archives/{archive_id}", response_model=ArchiveResponse)
def get_archive(archive_id: int, db: Session = Depends(get_db)):
    archive = crud.get_archive(db, archive_id)
    if archive is None:
        raise HTTPException(status_code=404, detail="Archive not found")
    return archive


@app.patch("/api/archives/{archive_id}", response_model=ArchiveResponse)
def update_archive(
    archive_id: int,
    payload: ArchiveUpdate,
    db: Session = Depends(get_db),
):
    archive = crud.update_archive(
        db,
        archive_id,
        content=payload.content,
        tweet_created_at=payload.tweet_created_at,
        clear_tweet_created_at=payload.clear_tweet_created_at,
        is_favorite=payload.is_favorite,
        is_pinned=payload.is_pinned,
    )
    if archive is None:
        raise HTTPException(status_code=404, detail="Archive not found")
    return archive


@app.delete("/api/archives/{archive_id}")
def delete_archive(archive_id: int, db: Session = Depends(get_db)):
    deleted = crud.delete_archive(db, archive_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Archive not found")
    return {"message": "deleted", "id": archive_id}


# ---- Media ----


@app.post("/api/archives/{archive_id}/media/upload", response_model=MediaResponse)
def upload_media(
    archive_id: int,
    file: UploadFile = File(...),
    spoiler: bool = Query(default=True),
    db: Session = Depends(get_db),
):
    archive = crud.get_archive(db, archive_id)
    if archive is None:
        raise HTTPException(status_code=404, detail="Archive not found")

    if crud.count_archive_media(db, archive_id) >= MAX_MEDIA_PER_ARCHIVE:
        raise HTTPException(
            status_code=400,
            detail=f"Maximum of {MAX_MEDIA_PER_ARCHIVE} media items per archive reached",
        )

    try:
        saved = save_media_upload(file)
    except StorageValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    media = Media(
        archive_id=archive_id,
        filename=saved.filename,
        file_path=saved.file_path,
        thumbnail_path=saved.thumbnail_path,
        media_type=saved.media_type,
        width=saved.width,
        height=saved.height,
        size=saved.size,
        sha256=saved.sha256,
        spoiler=spoiler,
    )
    db.add(media)
    try:
        db.commit()
        db.refresh(media)
    except Exception:
        db.rollback()
        delete_storage_file(saved.file_path)
        delete_storage_file(saved.thumbnail_path)
        raise

    return media


@app.get("/api/media/{media_id}", response_model=MediaResponse)
def get_media(media_id: int, db: Session = Depends(get_db)):
    media = crud.get_media(db, media_id)
    if media is None:
        raise HTTPException(status_code=404, detail="Media not found")
    return media


@app.patch("/api/media/{media_id}/spoiler", response_model=MediaResponse)
def update_media_spoiler(
    media_id: int,
    payload: MediaSpoilerUpdate | None = Body(default=None),
    db: Session = Depends(get_db),
):
    spoiler_value = payload.spoiler if payload is not None else None
    media = crud.set_media_spoiler(db, media_id, spoiler=spoiler_value)
    if media is None:
        raise HTTPException(status_code=404, detail="Media not found")
    return media


@app.delete("/api/media/{media_id}")
def delete_media(media_id: int, db: Session = Depends(get_db)):
    deleted = crud.delete_media(db, media_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Media not found")
    return {"message": "deleted", "id": media_id}


# ---- Tags ----


@app.get("/api/tags", response_model=list[TagResponse])
def list_all_tags(db: Session = Depends(get_db)):
    return crud.list_all_tags(db)


@app.get("/api/tags/stats", response_model=list[TagStatsResponse])
def list_tag_stats(db: Session = Depends(get_db)):
    return crud.list_tags_with_stats(db)


@app.patch("/api/tags/{tag_id}", response_model=TagResponse)
def rename_tag(tag_id: int, payload: TagUpdate, db: Session = Depends(get_db)):
    try:
        tag = crud.rename_tag(db, tag_id, payload.name)
    except crud.DuplicateTagError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if tag is None:
        raise HTTPException(status_code=404, detail="Tag not found")
    return tag


@app.delete("/api/tags/{tag_id}")
def delete_tag_global(tag_id: int, db: Session = Depends(get_db)):
    deleted = crud.delete_tag(db, tag_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Tag not found")
    return {"message": "deleted", "id": tag_id}


@app.post("/api/archives/{archive_id}/tags", response_model=TagResponse)
def add_tag(archive_id: int, tag: TagCreate, db: Session = Depends(get_db)):
    result = crud.add_tag_to_archive(db, archive_id, tag.name)
    if result is None:
        raise HTTPException(status_code=404, detail="Archive not found")
    return result


@app.get("/api/archives/{archive_id}/tags", response_model=list[TagResponse])
def list_tags(archive_id: int, db: Session = Depends(get_db)):
    if crud.get_archive(db, archive_id) is None:
        raise HTTPException(status_code=404, detail="Archive not found")
    return crud.get_archive_tags(db, archive_id)


@app.delete("/api/archives/{archive_id}/tags/{tag_id}")
def delete_tag(archive_id: int, tag_id: int, db: Session = Depends(get_db)):
    removed = crud.remove_tag_from_archive(db, archive_id, tag_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Tag association not found")
    return {"message": "deleted"}


# ---- Comments ----


@app.post("/api/archives/{archive_id}/comments", response_model=CommentResponse)
def create_comment(
    archive_id: int,
    comment: CommentCreate,
    db: Session = Depends(get_db),
):
    result = crud.create_comment(db, archive_id, comment.content)
    if result is None:
        raise HTTPException(status_code=404, detail="Archive not found")
    return result


@app.get("/api/archives/{archive_id}/comments", response_model=list[CommentResponse])
def list_comments(archive_id: int, db: Session = Depends(get_db)):
    if crud.get_archive(db, archive_id) is None:
        raise HTTPException(status_code=404, detail="Archive not found")
    return crud.get_comments(db, archive_id)


@app.patch("/api/comments/{comment_id}", response_model=CommentResponse)
def update_comment(
    comment_id: int,
    comment: CommentUpdate,
    db: Session = Depends(get_db),
):
    result = crud.update_comment(db, comment_id, comment.content)
    if result is None:
        raise HTTPException(status_code=404, detail="Comment not found")
    return result


@app.get("/api/comments/{comment_id}/history", response_model=list[CommentHistoryResponse])
def get_comment_history(comment_id: int, db: Session = Depends(get_db)):
    history = crud.get_comment_history(db, comment_id)
    if history is None:
        raise HTTPException(status_code=404, detail="Comment not found")
    return history


@app.delete("/api/comments/{comment_id}")
def remove_comment(comment_id: int, db: Session = Depends(get_db)):
    deleted = crud.delete_comment(db, comment_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Comment not found")
    return {"message": "deleted"}


# ---- Search & Timeline ----


@app.get("/api/search", response_model=list[ArchiveResponse])
def search(
    author: str | None = None,
    user_id: int | None = None,
    keyword: str | None = None,
    tag: str | None = None,
    comment: str | None = None,
    media_type: str | None = None,
    has_media: bool | None = None,
    favorite_only: bool = False,
    tweet_start: datetime | None = None,
    tweet_end: datetime | None = None,
    saved_start: datetime | None = None,
    saved_end: datetime | None = None,
    db: Session = Depends(get_db),
):
    return crud.search_archives(
        db,
        author=author,
        user_id=user_id,
        keyword=keyword,
        tag=tag,
        comment=comment,
        media_type=media_type,
        has_media=has_media,
        favorite_only=favorite_only,
        tweet_start=tweet_start,
        tweet_end=tweet_end,
        saved_start=saved_start,
        saved_end=saved_end,
    )


@app.get("/api/timeline", response_model=list[ArchiveResponse])
def timeline(
    response: Response,
    author: str | None = None,
    user_id: int | None = None,
    tag: str | None = None,
    favorite_only: bool = False,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    total = crud.count_timeline(
        db,
        author=author,
        user_id=user_id,
        tag=tag,
        favorite_only=favorite_only,
    )
    response.headers["X-Total-Count"] = str(total)
    return crud.get_timeline(
        db,
        author=author,
        user_id=user_id,
        tag=tag,
        favorite_only=favorite_only,
        limit=limit,
        offset=offset,
    )


@app.get("/api/gallery", response_model=list[GalleryMediaItem])
def gallery(
    response: Response,
    media_type: str | None = None,
    author: str | None = None,
    user_id: int | None = None,
    tag: str | None = None,
    favorite_only: bool = False,
    limit: int = Query(default=40, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    total = crud.count_gallery_media(
        db,
        media_type=media_type,
        author=author,
        user_id=user_id,
        tag=tag,
        favorite_only=favorite_only,
    )
    response.headers["X-Total-Count"] = str(total)
    return crud.list_gallery_media(
        db,
        media_type=media_type,
        author=author,
        user_id=user_id,
        tag=tag,
        favorite_only=favorite_only,
        limit=limit,
        offset=offset,
    )


# ---- Export & Storage Maintenance ----


@app.get("/api/export/json")
def export_json(db: Session = Depends(get_db)):
    bundle = crud.export_vault_bundle(db)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    payload = json.dumps(bundle, ensure_ascii=False, indent=2).encode("utf-8")
    return Response(
        content=payload,
        media_type="application/json; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="tweetvault-backup-{stamp}.json"',
        },
    )


def _scan_storage_audit(db: Session) -> StorageAuditResponse:
    referenced = crud.collect_referenced_storage_paths(db)
    data_root = storage_mod.DATA_DIR.resolve()
    disk_files: dict[str, int] = {}

    for folder in (storage_mod.MEDIA_DIR, storage_mod.AVATAR_DIR, storage_mod.THUMBNAIL_DIR):
        if not folder.exists():
            continue
        for p in folder.rglob("*"):
            if p.is_file():
                rel = p.resolve().relative_to(data_root).as_posix()
                disk_files[rel] = p.stat().st_size

    orphans = [
        StorageOrphanFile(path=rel, size=size)
        for rel, size in sorted(disk_files.items())
        if rel not in referenced
    ]
    missing = sorted(rel for rel in referenced if rel not in disk_files)
    dup_groups = crud.find_duplicate_media_groups(db)

    return StorageAuditResponse(
        total_files=len(disk_files),
        total_bytes=sum(disk_files.values()),
        referenced_files=len(referenced),
        orphan_files=orphans,
        orphan_bytes=sum(o.size for o in orphans),
        missing_files=missing,
        duplicate_media_groups=dup_groups,
    )


@app.get("/api/storage/audit", response_model=StorageAuditResponse)
def audit_storage(db: Session = Depends(get_db)):
    return _scan_storage_audit(db)


@app.post("/api/storage/cleanup-orphans", response_model=StorageCleanupResponse)
def cleanup_storage_orphans(db: Session = Depends(get_db)):
    audit = _scan_storage_audit(db)
    deleted_paths: list[str] = []
    freed_bytes = 0
    for item in audit.orphan_files:
        delete_storage_file(item.path)
        if not storage_file_exists(item.path):
            deleted_paths.append(item.path)
            freed_bytes += item.size
    return StorageCleanupResponse(
        deleted_count=len(deleted_paths),
        freed_bytes=freed_bytes,
        deleted_paths=deleted_paths,
    )


@app.post("/api/backup/restore", response_model=BackupRestoreResponse)
def restore_backup_json(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    raw = file.file.read(50 * 1024 * 1024 + 1)
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded backup file is empty")
    if len(raw) > 50 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Backup file exceeds 50 MB limit")
    try:
        bundle = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid JSON backup file: {exc}") from exc

    try:
        summary = crud.restore_vault_bundle(db, bundle)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return summary


# ---- Optional Single-Process Frontend Hosting ----

if SERVE_FRONTEND and (FRONTEND_DIST_DIR / "index.html").is_file():
    _assets_dir = FRONTEND_DIST_DIR / "assets"
    if _assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(_assets_dir)), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa_fallback(full_path: str):
        if (
            full_path.startswith("api/")
            or full_path == "api"
            or full_path.startswith("storage/")
            or full_path in ("docs", "redoc", "openapi.json")
        ):
            raise HTTPException(status_code=404, detail="Not found")
        candidate = (FRONTEND_DIST_DIR / full_path).resolve()
        dist_root = FRONTEND_DIST_DIR.resolve()
        if dist_root in candidate.parents and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST_DIR / "index.html")
