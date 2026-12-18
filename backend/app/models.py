from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship

from .database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class UTCDateTime(TypeDecorator):
    """Stores UTC datetimes and always returns timezone-aware UTC datetimes."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if isinstance(value, str):
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        if isinstance(value, str):
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    twitter_id = Column(String, nullable=False, unique=True, index=True)
    username = Column(String, nullable=False, index=True)
    display_name = Column(String, nullable=True)
    avatar_path = Column(String, nullable=True)
    avatar_source_url = Column(String, nullable=True)

    archives = relationship("Archive", back_populates="user")
    profile_history = relationship(
        "UserProfileHistory",
        back_populates="user",
        order_by="desc(UserProfileHistory.recorded_at), desc(UserProfileHistory.id)",
        cascade="all, delete-orphan",
    )


class UserProfileHistory(Base):
    __tablename__ = "user_profile_history"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    username = Column(String, nullable=False, index=True)
    display_name = Column(String, nullable=True, index=True)
    avatar_path = Column(String, nullable=True)
    avatar_source_url = Column(String, nullable=True)
    recorded_at = Column(UTCDateTime, nullable=False, default=utcnow)

    user = relationship("User", back_populates="profile_history")


class Archive(Base):
    __tablename__ = "archives"

    id = Column(Integer, primary_key=True, index=True)
    url = Column(String, nullable=False, unique=True, index=True)
    tweet_id = Column(String, nullable=True, unique=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    content = Column(Text, nullable=False, default="")
    tweet_created_at = Column(UTCDateTime, nullable=True, index=True)
    saved_at = Column(UTCDateTime, nullable=False, default=utcnow)
    is_favorite = Column(Boolean, nullable=False, default=False, index=True)
    is_pinned = Column(Boolean, nullable=False, default=False, index=True)

    user = relationship("User", back_populates="archives")
    media = relationship(
        "Media",
        back_populates="archive",
        order_by="Media.id",
        cascade="all, delete-orphan",
    )
    archive_tags = relationship(
        "ArchiveTag",
        back_populates="archive",
        cascade="all, delete-orphan",
    )
    tags = relationship(
        "Tag",
        secondary="archive_tags",
        viewonly=True,
        order_by="Tag.name",
    )
    comments = relationship(
        "Comment",
        back_populates="archive",
        order_by="Comment.created_at",
        cascade="all, delete-orphan",
    )


class Media(Base):
    __tablename__ = "media"

    id = Column(Integer, primary_key=True, index=True)
    archive_id = Column(
        Integer,
        ForeignKey("archives.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    filename = Column(String, nullable=False)
    file_path = Column(String, nullable=False)
    thumbnail_path = Column(String, nullable=True)
    media_type = Column(String, nullable=False, default="image")
    width = Column(Integer, nullable=True)
    height = Column(Integer, nullable=True)
    size = Column(Integer, nullable=True)
    sha256 = Column(String(64), nullable=True, index=True)
    spoiler = Column(Boolean, nullable=False, default=True)

    archive = relationship("Archive", back_populates="media")


class Tag(Base):
    __tablename__ = "tags"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, nullable=False, index=True)
    created_at = Column(UTCDateTime, nullable=False, default=utcnow)


class ArchiveTag(Base):
    __tablename__ = "archive_tags"
    __table_args__ = (
        UniqueConstraint("archive_id", "tag_id", name="uq_archive_tag"),
    )

    id = Column(Integer, primary_key=True, index=True)
    archive_id = Column(
        Integer,
        ForeignKey("archives.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    tag_id = Column(
        Integer,
        ForeignKey("tags.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    created_at = Column(UTCDateTime, nullable=False, default=utcnow)

    archive = relationship("Archive", back_populates="archive_tags")
    tag = relationship("Tag")


class Comment(Base):
    __tablename__ = "comments"

    id = Column(Integer, primary_key=True, index=True)
    archive_id = Column(
        Integer,
        ForeignKey("archives.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    content = Column(Text, nullable=False)
    created_at = Column(UTCDateTime, nullable=False, default=utcnow)
    updated_at = Column(UTCDateTime, nullable=False, default=utcnow, onupdate=utcnow)

    archive = relationship("Archive", back_populates="comments")
    history = relationship(
        "CommentHistory",
        back_populates="comment",
        order_by="desc(CommentHistory.created_at), desc(CommentHistory.id)",
        cascade="all, delete-orphan",
    )


class CommentHistory(Base):
    __tablename__ = "comment_history"

    id = Column(Integer, primary_key=True, index=True)
    comment_id = Column(
        Integer,
        ForeignKey("comments.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    content = Column(Text, nullable=False)
    created_at = Column(UTCDateTime, nullable=False, default=utcnow)

    comment = relationship("Comment", back_populates="history")
