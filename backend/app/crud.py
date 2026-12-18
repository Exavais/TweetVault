from datetime import datetime, timezone

from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from .migrations import extract_tweet_id
from .models import (
    Archive,
    ArchiveTag,
    Comment,
    CommentHistory,
    Media,
    Tag,
    User,
    UserProfileHistory,
    utcnow,
)
from .storage import delete_storage_file, storage_file_exists


class DuplicateArchiveError(Exception):
    def __init__(self, existing: Archive):
        self.existing = existing
        super().__init__(f"Archive already exists (id={existing.id})")


class DuplicateUserError(Exception):
    def __init__(self, twitter_id: str):
        self.twitter_id = twitter_id
        super().__init__(f"User with twitter_id={twitter_id!r} already exists")


class DuplicateTagError(Exception):
    def __init__(self, name: str):
        self.name = name
        super().__init__(f"Tag {name!r} already exists")


def _normalize_dt(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _archive_loader_options():
    return (
        selectinload(Archive.user),
        selectinload(Archive.media),
        selectinload(Archive.tags),
    )


def get_user(db: Session, user_id: int) -> User | None:
    return db.query(User).filter(User.id == user_id).first()


def get_user_by_twitter_id(db: Session, twitter_id: str) -> User | None:
    return db.query(User).filter(User.twitter_id == twitter_id).first()


def list_users(db: Session) -> list[User]:
    return db.query(User).order_by(User.id.asc()).all()


def list_users_with_stats(db: Session) -> list[dict]:
    users = (
        db.query(User)
        .options(selectinload(User.profile_history))
        .order_by(User.id.asc())
        .all()
    )
    counts = dict(
        db.query(Archive.user_id, func.count(Archive.id))
        .group_by(Archive.user_id)
        .all()
    )
    items: list[dict] = []
    for u in users:
        prev_names: list[str] = []
        seen = {u.username.lower()}
        for snap in u.profile_history:
            if snap.username and snap.username.lower() not in seen:
                prev_names.append(snap.username)
                seen.add(snap.username.lower())
        items.append(
            {
                "id": u.id,
                "twitter_id": u.twitter_id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_path": u.avatar_path,
                "archive_count": int(counts.get(u.id, 0)),
                "history_count": len(u.profile_history),
                "previous_usernames": prev_names,
            }
        )
    items.sort(key=lambda x: (-x["archive_count"], x["id"]))
    return items


def get_user_profile_history(db: Session, user_id: int) -> list[UserProfileHistory]:
    return (
        db.query(UserProfileHistory)
        .filter(UserProfileHistory.user_id == user_id)
        .order_by(UserProfileHistory.recorded_at.desc(), UserProfileHistory.id.desc())
        .all()
    )


def find_reusable_avatar_path(
    db: Session,
    user: User,
    avatar_source_url: str | None,
) -> str | None:
    """Return an existing local avatar_path if this user already downloaded avatar_source_url."""
    if not avatar_source_url:
        return None
    if user.avatar_source_url == avatar_source_url and storage_file_exists(user.avatar_path):
        return user.avatar_path

    match = (
        db.query(UserProfileHistory)
        .filter(
            UserProfileHistory.user_id == user.id,
            UserProfileHistory.avatar_source_url == avatar_source_url,
            UserProfileHistory.avatar_path.isnot(None),
        )
        .order_by(UserProfileHistory.id.desc())
        .first()
    )
    if match and storage_file_exists(match.avatar_path):
        return match.avatar_path
    return None


def record_user_profile_snapshot_in_tx(db: Session, user: User) -> UserProfileHistory | None:
    """Append a profile history snapshot if user's username, display_name, or avatar_path changed."""
    latest = (
        db.query(UserProfileHistory)
        .filter(UserProfileHistory.user_id == user.id)
        .order_by(UserProfileHistory.id.desc())
        .first()
    )
    if (
        latest is not None
        and latest.username == user.username
        and latest.display_name == user.display_name
        and latest.avatar_path == user.avatar_path
    ):
        if user.avatar_source_url and not latest.avatar_source_url:
            latest.avatar_source_url = user.avatar_source_url
            db.flush()
        return None

    snap = UserProfileHistory(
        user_id=user.id,
        username=user.username,
        display_name=user.display_name,
        avatar_path=user.avatar_path,
        avatar_source_url=user.avatar_source_url,
        recorded_at=utcnow(),
    )
    db.add(snap)
    db.flush()
    return snap


def create_user(
    db: Session,
    *,
    twitter_id: str,
    username: str,
    display_name: str | None = None,
) -> User:
    existing = db.query(User).filter(User.twitter_id == twitter_id).first()
    if existing:
        raise DuplicateUserError(twitter_id)

    user = User(
        twitter_id=twitter_id,
        username=username,
        display_name=display_name,
    )
    db.add(user)
    try:
        db.flush()
        record_user_profile_snapshot_in_tx(db, user)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise DuplicateUserError(twitter_id) from exc
    db.refresh(user)
    return user


def update_user(
    db: Session,
    user_id: int,
    *,
    username: str | None = None,
    display_name: str | None = None,
) -> User | None:
    user = get_user(db, user_id)
    if user is None:
        return None
    record_user_profile_snapshot_in_tx(db, user)
    if username is not None:
        user.username = username
    if display_name is not None:
        user.display_name = display_name
    record_user_profile_snapshot_in_tx(db, user)
    db.commit()
    db.refresh(user)
    return user


def get_or_create_user(
    db: Session,
    twitter_id: str,
    username: str,
    display_name: str | None = None,
    avatar_path: str | None = None,
    avatar_source_url: str | None = None,
) -> User:
    """Find or create a User by twitter_id within the current transaction (no commit)."""
    user = db.query(User).filter(User.twitter_id == twitter_id).first()
    if user is None:
        try:
            with db.begin_nested():
                user = User(
                    twitter_id=twitter_id,
                    username=username,
                    display_name=display_name,
                    avatar_path=avatar_path,
                    avatar_source_url=avatar_source_url,
                )
                db.add(user)
                db.flush()
                record_user_profile_snapshot_in_tx(db, user)
            return user
        except IntegrityError:
            user = db.query(User).filter(User.twitter_id == twitter_id).first()
            if user is None:
                raise

    # Ensure previous profile state is captured before updating
    record_user_profile_snapshot_in_tx(db, user)
    user.username = username
    if display_name is not None:
        user.display_name = display_name
    if avatar_path is not None:
        user.avatar_path = avatar_path
    if avatar_source_url is not None:
        user.avatar_source_url = avatar_source_url
    db.flush()
    record_user_profile_snapshot_in_tx(db, user)
    return user


def find_existing_archive(
    db: Session,
    *,
    url: str,
    tweet_id: str | None,
) -> Archive | None:
    conditions = [Archive.url == url]
    if tweet_id:
        conditions.append(Archive.tweet_id == tweet_id)
    return (
        db.query(Archive)
        .options(*_archive_loader_options())
        .filter(or_(*conditions))
        .first()
    )


def create_archive_with_user(
    db: Session,
    *,
    url: str,
    tweet_id: str | None,
    twitter_id: str,
    username: str,
    display_name: str | None,
    content: str,
    tweet_created_at: datetime | None,
    avatar_path: str | None = None,
    avatar_source_url: str | None = None,
    tag_names: list[str] | None = None,
    comment_texts: list[str] | None = None,
    media_records: list[dict] | None = None,
) -> Archive:
    resolved_tweet_id = tweet_id or extract_tweet_id(url)
    existing = find_existing_archive(db, url=url, tweet_id=resolved_tweet_id)
    if existing:
        raise DuplicateArchiveError(existing)

    try:
        user = get_or_create_user(
            db,
            twitter_id=twitter_id,
            username=username,
            display_name=display_name,
            avatar_path=avatar_path,
            avatar_source_url=avatar_source_url,
        )
        db_archive = Archive(
            url=url,
            tweet_id=resolved_tweet_id,
            user_id=user.id,
            content=content,
            tweet_created_at=_normalize_dt(tweet_created_at),
            saved_at=utcnow(),
        )
        db.add(db_archive)
        db.flush()

        for rec in media_records or []:
            db.add(
                Media(
                    archive_id=db_archive.id,
                    filename=rec["filename"],
                    file_path=rec["file_path"],
                    thumbnail_path=rec.get("thumbnail_path"),
                    media_type=rec["media_type"],
                    width=rec.get("width"),
                    height=rec.get("height"),
                    size=rec.get("size"),
                    sha256=rec.get("sha256"),
                    spoiler=rec.get("spoiler", True),
                )
            )

        for raw_tag in tag_names or []:
            cleaned = raw_tag.strip().lstrip("#")
            if cleaned:
                _link_tag_in_tx(db, db_archive.id, cleaned)

        for raw_comment in comment_texts or []:
            cleaned = raw_comment.strip()
            if cleaned:
                db.add(Comment(archive_id=db_archive.id, content=cleaned))

        db.commit()
    except IntegrityError as exc:
        db.rollback()
        existing = find_existing_archive(db, url=url, tweet_id=resolved_tweet_id)
        if existing:
            raise DuplicateArchiveError(existing) from exc
        raise
    except Exception:
        db.rollback()
        raise

    return get_archive(db, db_archive.id)  # type: ignore[return-value]


def get_archives(db: Session) -> list[Archive]:
    return (
        db.query(Archive)
        .options(*_archive_loader_options())
        .order_by(
            Archive.tweet_created_at.is_(None).asc(),
            Archive.tweet_created_at.desc(),
            Archive.saved_at.desc(),
            Archive.id.desc(),
        )
        .all()
    )


def get_archive(db: Session, archive_id: int) -> Archive | None:
    return (
        db.query(Archive)
        .options(*_archive_loader_options())
        .filter(Archive.id == archive_id)
        .first()
    )


def update_archive(
    db: Session,
    archive_id: int,
    *,
    content: str | None = None,
    tweet_created_at: datetime | None = None,
    clear_tweet_created_at: bool = False,
) -> Archive | None:
    item = get_archive(db, archive_id)
    if item is None:
        return None
    if content is not None:
        item.content = content
    if clear_tweet_created_at:
        item.tweet_created_at = None
    elif tweet_created_at is not None:
        item.tweet_created_at = _normalize_dt(tweet_created_at)
    db.commit()
    return get_archive(db, archive_id)


def delete_archive(db: Session, archive_id: int) -> bool:
    item = get_archive(db, archive_id)
    if item is None:
        return False

    paths_to_remove: list[str] = []
    for m in item.media:
        if m.file_path:
            paths_to_remove.append(m.file_path)
        if m.thumbnail_path:
            paths_to_remove.append(m.thumbnail_path)

    db.delete(item)
    db.commit()

    for rel_path in paths_to_remove:
        delete_storage_file(rel_path)

    return True


def get_media(db: Session, media_id: int) -> Media | None:
    return db.query(Media).filter(Media.id == media_id).first()


def count_archive_media(db: Session, archive_id: int) -> int:
    return db.query(Media).filter(Media.archive_id == archive_id).count()


def set_media_spoiler(
    db: Session,
    media_id: int,
    spoiler: bool | None = None,
) -> Media | None:
    media = get_media(db, media_id)
    if media is None:
        return None
    media.spoiler = (not media.spoiler) if spoiler is None else spoiler
    db.commit()
    db.refresh(media)
    return media


def delete_media(db: Session, media_id: int) -> bool:
    media = get_media(db, media_id)
    if media is None:
        return False
    file_path = media.file_path
    thumb_path = media.thumbnail_path
    db.delete(media)
    db.commit()
    delete_storage_file(file_path)
    delete_storage_file(thumb_path)
    return True


def list_all_tags(db: Session) -> list[Tag]:
    return db.query(Tag).order_by(Tag.name.asc()).all()


def list_tags_with_stats(db: Session) -> list[dict]:
    rows = (
        db.query(Tag.id, Tag.name, func.count(ArchiveTag.archive_id).label("cnt"))
        .outerjoin(ArchiveTag, Tag.id == ArchiveTag.tag_id)
        .group_by(Tag.id, Tag.name)
        .order_by(func.count(ArchiveTag.archive_id).desc(), Tag.name.asc())
        .all()
    )
    return [{"id": tid, "name": name, "archive_count": int(cnt)} for tid, name, cnt in rows]


def rename_tag(db: Session, tag_id: int, new_name: str) -> Tag | None:
    tag = db.query(Tag).filter(Tag.id == tag_id).first()
    if tag is None:
        return None
    if tag.name == new_name:
        return tag
    conflict = db.query(Tag).filter(Tag.name == new_name, Tag.id != tag_id).first()
    if conflict is not None:
        raise DuplicateTagError(new_name)
    tag.name = new_name
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise DuplicateTagError(new_name) from exc
    db.refresh(tag)
    return tag


def delete_tag(db: Session, tag_id: int) -> bool:
    tag = db.query(Tag).filter(Tag.id == tag_id).first()
    if tag is None:
        return False
    db.query(ArchiveTag).filter(ArchiveTag.tag_id == tag_id).delete()
    db.delete(tag)
    db.commit()
    return True


def _get_or_create_tag_in_tx(db: Session, name: str) -> Tag:
    tag = db.query(Tag).filter(Tag.name == name).first()
    if tag is not None:
        return tag
    try:
        with db.begin_nested():
            tag = Tag(name=name)
            db.add(tag)
            db.flush()
        return tag
    except IntegrityError:
        tag = db.query(Tag).filter(Tag.name == name).first()
        if tag is None:
            raise
        return tag


def _link_tag_in_tx(db: Session, archive_id: int, tag_name: str) -> Tag:
    tag = _get_or_create_tag_in_tx(db, tag_name)
    exists = (
        db.query(ArchiveTag)
        .filter(ArchiveTag.archive_id == archive_id, ArchiveTag.tag_id == tag.id)
        .first()
    )
    if exists is None:
        try:
            with db.begin_nested():
                db.add(ArchiveTag(archive_id=archive_id, tag_id=tag.id))
                db.flush()
        except IntegrityError:
            pass
    return tag


def add_tag_to_archive(db: Session, archive_id: int, tag_name: str) -> Tag | None:
    archive = db.query(Archive).filter(Archive.id == archive_id).first()
    if archive is None:
        return None
    tag = _link_tag_in_tx(db, archive_id, tag_name)
    db.commit()
    db.refresh(tag)
    return tag


def get_archive_tags(db: Session, archive_id: int) -> list[Tag]:
    return (
        db.query(Tag)
        .join(ArchiveTag, Tag.id == ArchiveTag.tag_id)
        .filter(ArchiveTag.archive_id == archive_id)
        .order_by(Tag.name.asc())
        .all()
    )


def remove_tag_from_archive(db: Session, archive_id: int, tag_id: int) -> bool:
    relation = (
        db.query(ArchiveTag)
        .filter(ArchiveTag.archive_id == archive_id, ArchiveTag.tag_id == tag_id)
        .first()
    )
    if relation is None:
        return False
    db.delete(relation)
    db.commit()
    return True


def create_comment(db: Session, archive_id: int, content: str) -> Comment | None:
    archive = db.query(Archive).filter(Archive.id == archive_id).first()
    if archive is None:
        return None
    comment = Comment(archive_id=archive_id, content=content)
    db.add(comment)
    db.commit()
    return (
        db.query(Comment)
        .options(selectinload(Comment.history))
        .filter(Comment.id == comment.id)
        .first()
    )


def get_comments(db: Session, archive_id: int) -> list[Comment]:
    return (
        db.query(Comment)
        .options(selectinload(Comment.history))
        .filter(Comment.archive_id == archive_id)
        .order_by(Comment.created_at.asc(), Comment.id.asc())
        .all()
    )


def get_comment_history(db: Session, comment_id: int) -> list[CommentHistory] | None:
    comment = db.query(Comment).filter(Comment.id == comment_id).first()
    if comment is None:
        return None
    return (
        db.query(CommentHistory)
        .filter(CommentHistory.comment_id == comment_id)
        .order_by(CommentHistory.created_at.desc(), CommentHistory.id.desc())
        .all()
    )


def update_comment(db: Session, comment_id: int, content: str) -> Comment | None:
    comment = (
        db.query(Comment)
        .options(selectinload(Comment.history))
        .filter(Comment.id == comment_id)
        .first()
    )
    if comment is None:
        return None
    if content != comment.content:
        db.add(
            CommentHistory(
                comment_id=comment.id,
                content=comment.content,
                created_at=comment.updated_at or comment.created_at or utcnow(),
            )
        )
        comment.content = content
        comment.updated_at = utcnow()
        db.commit()
    return (
        db.query(Comment)
        .options(selectinload(Comment.history))
        .filter(Comment.id == comment_id)
        .first()
    )


def delete_comment(db: Session, comment_id: int) -> bool:
    comment = db.query(Comment).filter(Comment.id == comment_id).first()
    if comment is None:
        return False
    db.delete(comment)
    db.commit()
    return True


def search_archives(
    db: Session,
    *,
    author: str | None = None,
    user_id: int | None = None,
    keyword: str | None = None,
    tag: str | None = None,
    comment: str | None = None,
    media_type: str | None = None,
    has_media: bool | None = None,
    tweet_start: datetime | None = None,
    tweet_end: datetime | None = None,
    saved_start: datetime | None = None,
    saved_end: datetime | None = None,
) -> list[Archive]:
    query = db.query(Archive).options(*_archive_loader_options())

    if user_id is not None:
        query = query.filter(Archive.user_id == user_id)

    if author and author.strip():
        needle = f"%{author.strip().lstrip('@')}%"
        query = query.filter(
            Archive.user.has(
                or_(
                    User.username.ilike(needle),
                    User.display_name.ilike(needle),
                    User.profile_history.any(
                        or_(
                            UserProfileHistory.username.ilike(needle),
                            UserProfileHistory.display_name.ilike(needle),
                        )
                    ),
                )
            )
        )

    if keyword and keyword.strip():
        query = query.filter(Archive.content.ilike(f"%{keyword.strip()}%"))

    if tweet_start is not None:
        query = query.filter(Archive.tweet_created_at >= _normalize_dt(tweet_start))

    if tweet_end is not None:
        query = query.filter(Archive.tweet_created_at <= _normalize_dt(tweet_end))

    if saved_start is not None:
        query = query.filter(Archive.saved_at >= _normalize_dt(saved_start))

    if saved_end is not None:
        query = query.filter(Archive.saved_at <= _normalize_dt(saved_end))

    if tag and tag.strip():
        tag_needle = f"%{tag.strip().lstrip('#')}%"
        query = (
            query.join(ArchiveTag, Archive.id == ArchiveTag.archive_id)
            .join(Tag, Tag.id == ArchiveTag.tag_id)
            .filter(Tag.name.ilike(tag_needle))
        )

    if comment and comment.strip():
        query = query.join(Comment, Archive.id == Comment.archive_id).filter(
            Comment.content.ilike(f"%{comment.strip()}%")
        )

    if media_type and media_type.strip().lower() in ("image", "video"):
        mt = media_type.strip().lower()
        query = query.filter(Archive.media.any(Media.media_type == mt))

    if has_media is True:
        query = query.filter(Archive.media.any())
    elif has_media is False:
        query = query.filter(~Archive.media.any())

    return (
        query.distinct()
        .order_by(
            Archive.tweet_created_at.is_(None).asc(),
            Archive.tweet_created_at.desc(),
            Archive.saved_at.desc(),
            Archive.id.desc(),
        )
        .all()
    )


def _timeline_base_query(
    db: Session,
    *,
    author: str | None = None,
    user_id: int | None = None,
    tag: str | None = None,
):
    query = db.query(Archive)

    if user_id is not None:
        query = query.filter(Archive.user_id == user_id)

    if author and author.strip():
        clean_author = author.strip().lstrip("@")
        query = query.filter(
            Archive.user.has(
                or_(
                    User.username.ilike(clean_author),
                    User.profile_history.any(
                        UserProfileHistory.username.ilike(clean_author)
                    ),
                )
            )
        )

    if tag and tag.strip():
        clean_tag = tag.strip().lstrip("#")
        query = query.filter(Archive.tags.any(Tag.name.ilike(clean_tag)))

    return query


def count_timeline(
    db: Session,
    *,
    author: str | None = None,
    user_id: int | None = None,
    tag: str | None = None,
) -> int:
    return _timeline_base_query(db, author=author, user_id=user_id, tag=tag).count()


def get_timeline(
    db: Session,
    *,
    author: str | None = None,
    user_id: int | None = None,
    tag: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[Archive]:
    query = _timeline_base_query(
        db, author=author, user_id=user_id, tag=tag
    ).options(*_archive_loader_options())

    return (
        query.order_by(
            Archive.tweet_created_at.is_(None).asc(),
            Archive.tweet_created_at.desc(),
            Archive.saved_at.desc(),
            Archive.id.desc(),
        )
        .offset(max(0, offset))
        .limit(min(max(1, limit), 500))
        .all()
    )


def export_vault_bundle(db: Session) -> dict:
    users = (
        db.query(User)
        .options(selectinload(User.profile_history))
        .order_by(User.id.asc())
        .all()
    )
    tags = db.query(Tag).order_by(Tag.name.asc()).all()
    archives = (
        db.query(Archive)
        .options(
            selectinload(Archive.user),
            selectinload(Archive.media),
            selectinload(Archive.tags),
            selectinload(Archive.comments).selectinload(Comment.history),
        )
        .order_by(
            Archive.tweet_created_at.is_(None).asc(),
            Archive.tweet_created_at.desc(),
            Archive.id.desc(),
        )
        .all()
    )

    def _iso(dt: datetime | None) -> str | None:
        return dt.isoformat() if dt else None

    return {
        "version": "1.0",
        "exported_at": utcnow().isoformat(),
        "stats": {
            "users": len(users),
            "archives": len(archives),
            "media": sum(len(a.media) for a in archives),
            "tags": len(tags),
            "comments": sum(len(a.comments) for a in archives),
        },
        "users": [
            {
                "id": u.id,
                "twitter_id": u.twitter_id,
                "username": u.username,
                "display_name": u.display_name,
                "avatar_path": u.avatar_path,
                "avatar_source_url": u.avatar_source_url,
                "profile_history": [
                    {
                        "id": h.id,
                        "username": h.username,
                        "display_name": h.display_name,
                        "avatar_path": h.avatar_path,
                        "recorded_at": _iso(h.recorded_at),
                    }
                    for h in u.profile_history
                ],
            }
            for u in users
        ],
        "tags": [{"id": t.id, "name": t.name, "created_at": _iso(t.created_at)} for t in tags],
        "archives": [
            {
                "id": a.id,
                "url": a.url,
                "tweet_id": a.tweet_id,
                "user_id": a.user_id,
                "twitter_id": a.user.twitter_id,
                "username": a.user.username,
                "display_name": a.user.display_name,
                "content": a.content,
                "tweet_created_at": _iso(a.tweet_created_at),
                "saved_at": _iso(a.saved_at),
                "tags": [t.name for t in a.tags],
                "media": [
                    {
                        "id": m.id,
                        "filename": m.filename,
                        "file_path": m.file_path,
                        "thumbnail_path": m.thumbnail_path,
                        "media_type": m.media_type,
                        "width": m.width,
                        "height": m.height,
                        "size": m.size,
                        "sha256": m.sha256,
                        "spoiler": m.spoiler,
                    }
                    for m in a.media
                ],
                "comments": [
                    {
                        "id": c.id,
                        "content": c.content,
                        "created_at": _iso(c.created_at),
                        "updated_at": _iso(c.updated_at),
                        "history": [
                            {
                                "id": ch.id,
                                "content": ch.content,
                                "created_at": _iso(ch.created_at),
                            }
                            for ch in c.history
                        ],
                    }
                    for c in a.comments
                ],
            }
            for a in archives
        ],
    }


def collect_referenced_storage_paths(db: Session) -> set[str]:
    paths: set[str] = set()
    for fp, tp in db.query(Media.file_path, Media.thumbnail_path).all():
        if fp:
            paths.add(fp.replace("\\", "/"))
        if tp:
            paths.add(tp.replace("\\", "/"))
    for (ap,) in db.query(User.avatar_path).filter(User.avatar_path.isnot(None)).all():
        if ap:
            paths.add(ap.replace("\\", "/"))
    for (hap,) in (
        db.query(UserProfileHistory.avatar_path)
        .filter(UserProfileHistory.avatar_path.isnot(None))
        .all()
    ):
        if hap:
            paths.add(hap.replace("\\", "/"))
    return paths


def find_duplicate_media_groups(db: Session) -> list[dict]:
    rows = (
        db.query(Media.sha256, Media.id, Media.filename)
        .filter(Media.sha256.isnot(None))
        .order_by(Media.sha256.asc(), Media.id.asc())
        .all()
    )
    grouped: dict[str, list[tuple[int, str]]] = {}
    for digest, mid, fname in rows:
        grouped.setdefault(digest, []).append((mid, fname))
    return [
        {
            "sha256": digest,
            "count": len(items),
            "media_ids": [i[0] for i in items],
            "filenames": [i[1] for i in items],
        }
        for digest, items in grouped.items()
        if len(items) > 1
    ]
