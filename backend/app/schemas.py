from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


class UserCreate(BaseModel):
    twitter_id: str = Field(..., min_length=1)
    username: str = Field(..., min_length=1)
    display_name: str | None = None

    @field_validator("twitter_id")
    @classmethod
    def clean_twitter_id(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("twitter_id must not be empty")
        return cleaned

    @field_validator("username")
    @classmethod
    def clean_username(cls, v: str) -> str:
        cleaned = v.strip().lstrip("@")
        if not cleaned:
            raise ValueError("username must not be empty")
        return cleaned

    @field_validator("display_name")
    @classmethod
    def clean_display_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class UserUpdate(BaseModel):
    username: str | None = None
    display_name: str | None = None

    @field_validator("username")
    @classmethod
    def clean_username(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip().lstrip("@")
        if not cleaned:
            raise ValueError("username must not be empty")
        return cleaned

    @field_validator("display_name")
    @classmethod
    def clean_display_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    twitter_id: str
    username: str
    display_name: str | None = None
    avatar_path: str | None = None


class UserProfileHistoryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    username: str
    display_name: str | None = None
    avatar_path: str | None = None
    recorded_at: datetime


class UserStatsResponse(UserResponse):
    archive_count: int = 0
    history_count: int = 0
    previous_usernames: list[str] = Field(default_factory=list)


class MediaResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    filename: str
    file_path: str
    thumbnail_path: str | None = None
    media_type: str
    width: int | None = None
    height: int | None = None
    size: int | None = None
    sha256: str | None = None
    spoiler: bool = True


class MediaSpoilerUpdate(BaseModel):
    spoiler: bool | None = None


class TagCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)

    @field_validator("name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        cleaned = v.strip().lstrip("#")
        if not cleaned:
            raise ValueError("Tag name must not be empty")
        return cleaned


class TagResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str


class TagStatsResponse(TagResponse):
    archive_count: int = 0


class TagUpdate(TagCreate):
    pass


class CommentHistoryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    comment_id: int
    content: str
    created_at: datetime


class CommentCreate(BaseModel):
    content: str = Field(..., min_length=1)

    @field_validator("content")
    @classmethod
    def clean_content(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Comment content must not be empty")
        return cleaned


class CommentUpdate(BaseModel):
    content: str = Field(..., min_length=1)

    @field_validator("content")
    @classmethod
    def clean_content(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Comment content must not be empty")
        return cleaned


class CommentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    archive_id: int
    content: str
    created_at: datetime
    updated_at: datetime
    history: list[CommentHistoryResponse] = Field(default_factory=list)


class ArchiveUpdate(BaseModel):
    content: str | None = None
    tweet_created_at: datetime | None = None
    clear_tweet_created_at: bool = False
    is_favorite: bool | None = None
    is_pinned: bool | None = None


class ArchiveCreate(BaseModel):
    url: str = Field(..., min_length=1)
    tweet_id: str | None = None
    twitter_id: str = Field(..., min_length=1)
    username: str = Field(..., min_length=1)
    display_name: str | None = None
    avatar_url: str | None = None
    content: str = ""
    tweet_created_at: datetime | None = None

    @field_validator("url", "twitter_id")
    @classmethod
    def clean_required_str(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Field must not be empty")
        return cleaned

    @field_validator("username")
    @classmethod
    def clean_username(cls, v: str) -> str:
        cleaned = v.strip().lstrip("@")
        if not cleaned:
            raise ValueError("username must not be empty")
        return cleaned

    @field_validator("tweet_id", "display_name", "avatar_url")
    @classmethod
    def clean_optional_str(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class ImportMediaItem(BaseModel):
    url: str = Field(..., min_length=1)
    spoiler: bool = True
    thumbnail_url: str | None = None

    @field_validator("url")
    @classmethod
    def clean_url(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("media url must not be empty")
        return cleaned

    @field_validator("thumbnail_url")
    @classmethod
    def clean_thumbnail_url(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class ArchiveImport(ArchiveCreate):
    tags: list[str] = Field(default_factory=list)
    comments: list[str] = Field(default_factory=list)
    media: list[ImportMediaItem] = Field(default_factory=list)
    is_favorite: bool = False
    is_pinned: bool = False


class ImportFromUrlRequest(BaseModel):
    url: str = Field(..., min_length=1)
    tags: list[str] = Field(default_factory=list)
    comments: list[str] = Field(default_factory=list)
    spoiler: bool = True

    @field_validator("url")
    @classmethod
    def clean_url(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("url must not be empty")
        return cleaned


class GalleryMediaItem(BaseModel):
    id: int
    archive_id: int
    filename: str
    file_path: str
    thumbnail_path: str | None = None
    media_type: str
    width: int | None = None
    height: int | None = None
    size: int | None = None
    sha256: str | None = None
    spoiler: bool = True
    tweet_created_at: datetime | None = None
    saved_at: datetime
    archive_content: str = ""
    is_favorite: bool = False
    user: UserResponse


class BackupRestoreResponse(BaseModel):
    users_created: int = 0
    users_reused: int = 0
    archives_created: int = 0
    archives_skipped: int = 0
    tags_created: int = 0
    comments_created: int = 0
    media_records_created: int = 0
    errors: list[str] = Field(default_factory=list)


class TweetPreviewRequest(BaseModel):
    url: str = Field(..., min_length=1)

    @field_validator("url")
    @classmethod
    def clean_url(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("url must not be empty")
        return cleaned


class PreviewMediaItem(BaseModel):
    url: str
    thumbnail_url: str | None = None
    media_type: str
    width: int | None = None
    height: int | None = None
    spoiler: bool = True


class TweetPreviewResponse(BaseModel):
    url: str
    tweet_id: str
    already_archived: bool = False
    existing_archive_id: int | None = None
    twitter_id: str
    username: str
    display_name: str | None = None
    avatar_url: str | None = None
    content: str = ""
    tweet_created_at: datetime | None = None
    possibly_sensitive: bool = False
    media: list[PreviewMediaItem] = Field(default_factory=list)
    parser_source: str


class ArchiveResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    url: str
    tweet_id: str | None = None
    user: UserResponse
    content: str
    tweet_created_at: datetime | None = None
    saved_at: datetime
    is_favorite: bool = False
    is_pinned: bool = False
    media: list[MediaResponse] = Field(default_factory=list)
    tags: list[TagResponse] = Field(default_factory=list)


class StorageOrphanFile(BaseModel):
    path: str
    size: int


class DuplicateMediaGroup(BaseModel):
    sha256: str
    count: int
    media_ids: list[int]
    filenames: list[str]


class StorageAuditResponse(BaseModel):
    total_files: int
    total_bytes: int
    referenced_files: int
    orphan_files: list[StorageOrphanFile] = Field(default_factory=list)
    orphan_bytes: int = 0
    missing_files: list[str] = Field(default_factory=list)
    duplicate_media_groups: list[DuplicateMediaGroup] = Field(default_factory=list)


class StorageCleanupResponse(BaseModel):
    deleted_count: int
    freed_bytes: int
    deleted_paths: list[str] = Field(default_factory=list)
