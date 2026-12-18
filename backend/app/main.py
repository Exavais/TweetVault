from contextlib import asynccontextmanager
from datetime import datetime
import logging

from fastapi import Body, Depends, FastAPI, File, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session

from . import crud
from .config import CORS_ORIGINS, MAX_MEDIA_PER_ARCHIVE, STORAGE_DIR, ensure_storage_dirs
from .database import Base, engine, get_db
from .migrations import extract_tweet_id, run_startup_migrations
from .models import Media
from .schemas import (
    ArchiveCreate,
    ArchiveImport,
    ArchiveResponse,
    CommentCreate,
    CommentResponse,
    CommentUpdate,
    MediaResponse,
    MediaSpoilerUpdate,
    PreviewMediaItem,
    TagCreate,
    TagResponse,
    TweetPreviewRequest,
    TweetPreviewResponse,
    UserCreate,
    UserResponse,
    UserUpdate,
)
from .storage import (
    StorageValidationError,
    delete_storage_file,
    download_remote_file,
    fetch_preview_image,
    save_avatar_upload,
    save_media_upload,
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
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount(
    "/storage",
    StaticFiles(directory=str(STORAGE_DIR)),
    name="storage",
)


@app.get("/")
def root():
    return {"status": "running", "service": "TweetVault API", "version": "0.2.0"}


@app.get("/api/health")
def health():
    return {"status": "ok"}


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


@app.get("/api/users/{user_id}", response_model=UserResponse)
def get_user(user_id: int, db: Session = Depends(get_db)):
    user = crud.get_user(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    return user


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

    old_path = user.avatar_path
    user.avatar_path = new_path
    try:
        db.commit()
        db.refresh(user)
    except Exception:
        db.rollback()
        delete_storage_file(new_path)
        raise

    if old_path and old_path != new_path:
        delete_storage_file(old_path)

    return user


# ---- Archives ----


@app.post("/api/archives", response_model=ArchiveResponse)
def create_archive(payload: ArchiveCreate, db: Session = Depends(get_db)):
    downloaded_avatar: str | None = None
    if payload.avatar_url:
        try:
            info = download_remote_file(payload.avatar_url, is_avatar=True)
            downloaded_avatar = info.file_path
        except Exception as exc:
            logger.warning("Failed to download avatar from %s: %s", payload.avatar_url, exc)

    try:
        return crud.create_archive_with_user(
            db,
            url=payload.url,
            tweet_id=payload.tweet_id,
            twitter_id=payload.twitter_id,
            username=payload.username,
            display_name=payload.display_name,
            content=payload.content,
            tweet_created_at=payload.tweet_created_at,
            avatar_path=downloaded_avatar,
        )
    except crud.DuplicateArchiveError as exc:
        if downloaded_avatar:
            delete_storage_file(downloaded_avatar)
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Tweet is already archived",
                "existing_archive_id": exc.existing.id,
            },
        ) from exc
    except Exception:
        if downloaded_avatar:
            delete_storage_file(downloaded_avatar)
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

    saved_files: list[str] = []
    downloaded_avatar: str | None = None
    if payload.avatar_url:
        try:
            info = download_remote_file(payload.avatar_url, is_avatar=True)
            downloaded_avatar = info.file_path
            saved_files.append(downloaded_avatar)
        except Exception as exc:
            logger.warning("Import avatar download failed (%s): %s", payload.avatar_url, exc)

    media_records: list[dict] = []
    try:
        for item in payload.media:
            info = download_remote_file(
                item.url,
                is_avatar=False,
                fallback_thumbnail_url=item.thumbnail_url,
            )
            saved_files.append(info.file_path)
            if info.thumbnail_path:
                saved_files.append(info.thumbnail_path)
            media_records.append(
                {
                    "filename": info.filename,
                    "file_path": info.file_path,
                    "thumbnail_path": info.thumbnail_path,
                    "media_type": info.media_type,
                    "width": info.width,
                    "height": info.height,
                    "size": info.size,
                    "spoiler": item.spoiler,
                }
            )
    except Exception as exc:
        for path in saved_files:
            delete_storage_file(path)
        raise HTTPException(
            status_code=400,
            detail=f"Media download failed: {exc}",
        ) from exc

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
            avatar_path=downloaded_avatar,
            tag_names=payload.tags,
            comment_texts=payload.comments,
            media_records=media_records,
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


@app.get("/api/archives", response_model=list[ArchiveResponse])
def list_archives(db: Session = Depends(get_db)):
    return crud.get_archives(db)


@app.get("/api/archives/{archive_id}", response_model=ArchiveResponse)
def get_archive(archive_id: int, db: Session = Depends(get_db)):
    archive = crud.get_archive(db, archive_id)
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
    keyword: str | None = None,
    tag: str | None = None,
    comment: str | None = None,
    media_type: str | None = None,
    has_media: bool | None = None,
    tweet_start: datetime | None = None,
    tweet_end: datetime | None = None,
    saved_start: datetime | None = None,
    saved_end: datetime | None = None,
    db: Session = Depends(get_db),
):
    return crud.search_archives(
        db,
        author=author,
        keyword=keyword,
        tag=tag,
        comment=comment,
        media_type=media_type,
        has_media=has_media,
        tweet_start=tweet_start,
        tweet_end=tweet_end,
        saved_start=saved_start,
        saved_end=saved_end,
    )


@app.get("/api/timeline", response_model=list[ArchiveResponse])
def timeline(
    author: str | None = None,
    tag: str | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    return crud.get_timeline(
        db,
        author=author,
        tag=tag,
        limit=limit,
        offset=offset,
    )
