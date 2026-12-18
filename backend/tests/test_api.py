import json
import os
import shutil
import sqlite3
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import urllib.parse
import zlib
from pathlib import Path

import anyio
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker


def make_png_bytes(width: int = 16, height: int = 12) -> bytes:
    """Create a valid minimal PNG image of the requested dimensions."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw = b"".join(b"\x00" + (b"\x40\x80\xc0" * width) for _ in range(height))
    idat = zlib.compress(raw)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def make_mp4_header_bytes() -> bytes:
    """Create a minimal MP4 ftyp header payload for type detection tests."""
    return b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + (b"\x00" * 64)


class ASGIResponse:
    def __init__(self, status_code: int, headers: dict[str, str], body: bytes):
        self.status_code = status_code
        self.headers = headers
        self.content = body

    def json(self):
        return json.loads(self.content.decode("utf-8"))


class SimpleASGIClient:
    """Zero-dependency ASGI test client using anyio (already installed with FastAPI)."""

    def __init__(self, app):
        self.app = app

    def request(
        self,
        method: str,
        path: str,
        *,
        params: dict | None = None,
        json_body=None,
        files: dict[str, tuple[str, bytes, str]] | None = None,
    ) -> ASGIResponse:
        query_string = urllib.parse.urlencode(params or {}, doseq=True).encode("utf-8")
        headers: list[tuple[bytes, bytes]] = []
        body = b""

        if json_body is not None:
            body = json.dumps(json_body).encode("utf-8")
            headers.append((b"content-type", b"application/json"))
        elif files is not None:
            boundary = "----TweetVaultTestBoundary987654"
            parts: list[bytes] = []
            for field_name, (filename, content, content_type) in files.items():
                parts.append(f"--{boundary}\r\n".encode("utf-8"))
                parts.append(
                    f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'.encode("utf-8")
                )
                parts.append(f"Content-Type: {content_type}\r\n\r\n".encode("utf-8"))
                parts.append(content)
                parts.append(b"\r\n")
            parts.append(f"--{boundary}--\r\n".encode("utf-8"))
            body = b"".join(parts)
            headers.append((b"content-type", f"multipart/form-data; boundary={boundary}".encode("utf-8")))

        headers.append((b"content-length", str(len(body)).encode("utf-8")))

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method.upper(),
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("utf-8"),
            "query_string": query_string,
            "headers": headers,
            "server": ("testserver", 80),
            "client": ("127.0.0.1", 12345),
        }

        status_code = 500
        resp_headers: dict[str, str] = {}
        chunks: list[bytes] = []
        sent_body = False

        async def receive():
            nonlocal sent_body
            if not sent_body:
                sent_body = True
                return {"type": "http.request", "body": body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(message):
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
                for k, v in message.get("headers", []):
                    resp_headers[k.decode("latin-1").lower()] = v.decode("latin-1")
            elif message["type"] == "http.response.body":
                chunks.append(message.get("body", b""))

        async def runner():
            await self.app(scope, receive, send)

        anyio.run(runner)
        return ASGIResponse(status_code, resp_headers, b"".join(chunks))

    def get(self, path: str, **kwargs):
        return self.request("GET", path, **kwargs)

    def post(self, path: str, **kwargs):
        return self.request("POST", path, **kwargs)

    def patch(self, path: str, **kwargs):
        return self.request("PATCH", path, **kwargs)

    def delete(self, path: str, **kwargs):
        return self.request("DELETE", path, **kwargs)


class TweetVaultAPITestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = Path(tempfile.mkdtemp(prefix="tweetvault_test_"))
        cls.db_path = cls.temp_dir / "test.db"
        os.environ["DATABASE_URL"] = f"sqlite:///{cls.db_path.as_posix()}"

        import app.config as config_mod
        import app.database as db_mod
        import app.main as main_mod
        import app.storage as storage_mod

        cls.config_mod = config_mod
        cls.db_mod = db_mod
        cls.main_mod = main_mod
        cls.storage_mod = storage_mod

        # Redirect storage paths into temp_dir so tests never touch real storage
        cls._orig_paths = (
            config_mod.BACKEND_DIR,
            config_mod.STORAGE_DIR,
            config_mod.MEDIA_DIR,
            config_mod.AVATAR_DIR,
            config_mod.THUMBNAIL_DIR,
        )
        cls.test_storage = cls.temp_dir / "storage"
        for mod in (config_mod, storage_mod):
            mod.BACKEND_DIR = cls.temp_dir
            mod.STORAGE_DIR = cls.test_storage
            mod.MEDIA_DIR = cls.test_storage / "media"
            mod.AVATAR_DIR = cls.test_storage / "avatars"
            mod.THUMBNAIL_DIR = cls.test_storage / "thumbnails"
        config_mod.ensure_storage_dirs()

        # Override DB engine/session for isolated tests
        cls.engine = create_engine(
            f"sqlite:///{cls.db_path.as_posix()}",
            connect_args={"check_same_thread": False},
        )
        cls.TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=cls.engine)

        def override_get_db():
            db = cls.TestingSessionLocal()
            try:
                yield db
            finally:
                db.close()

        main_mod.app.dependency_overrides[db_mod.get_db] = override_get_db
        cls.client = SimpleASGIClient(main_mod.app)

    @classmethod
    def tearDownClass(cls):
        cls.main_mod.app.dependency_overrides.clear()
        cls.engine.dispose()
        shutil.rmtree(cls.temp_dir, ignore_errors=True)

    def setUp(self):
        self.db_mod.Base.metadata.drop_all(bind=self.engine)
        self.db_mod.Base.metadata.create_all(bind=self.engine)
        shutil.rmtree(self.test_storage, ignore_errors=True)
        self.config_mod.ensure_storage_dirs()

    def test_user_and_tweet_deduplication(self):
        payload1 = {
            "url": "https://x.com/alice/status/100001",
            "twitter_id": "tw_alice_1",
            "username": "@alice",
            "display_name": "Alice Old",
            "content": "First post",
            "tweet_created_at": "2026-08-20T10:00:00Z",
        }
        r1 = self.client.post("/api/archives", json_body=payload1)
        self.assertEqual(r1.status_code, 200)
        a1 = r1.json()
        self.assertEqual(a1["tweet_id"], "100001")
        self.assertEqual(a1["user"]["username"], "alice")
        self.assertTrue(a1["saved_at"].endswith("Z") or "+00:00" in a1["saved_at"])

        # Upload avatar for alice
        av = self.client.post(
            f"/api/users/{a1['user']['id']}/avatar/upload",
            files={"file": ("avatar.png", make_png_bytes(64, 64), "image/png")},
        )
        self.assertEqual(av.status_code, 200)
        avatar_path = av.json()["avatar_path"]
        self.assertTrue(avatar_path.startswith("storage/avatars/"))

        # Second post by same twitter_id with renamed username should reuse user and keep avatar
        payload2 = {
            "url": "https://x.com/alice_new/status/100002",
            "twitter_id": "tw_alice_1",
            "username": "alice_new",
            "display_name": None,
            "content": "Second post",
            "tweet_created_at": "2026-08-21T10:00:00Z",
        }
        r2 = self.client.post("/api/archives", json_body=payload2)
        self.assertEqual(r2.status_code, 200)
        a2 = r2.json()
        self.assertEqual(a2["user"]["id"], a1["user"]["id"])
        self.assertEqual(a2["user"]["username"], "alice_new")
        self.assertEqual(a2["user"]["display_name"], "Alice Old")
        self.assertEqual(a2["user"]["avatar_path"], avatar_path)

        users = self.client.get("/api/users").json()
        self.assertEqual(len(users), 1)

        # Duplicate tweet_id with different URL should return 409 and NOT create new user
        dup = self.client.post(
            "/api/archives",
            json_body={
                "url": "https://twitter.com/alice/status/100001",
                "twitter_id": "tw_other_999",
                "username": "other",
                "content": "Dup",
            },
        )
        self.assertEqual(dup.status_code, 409)
        self.assertEqual(len(self.client.get("/api/users").json()), 1)

    def test_timeline_ordering_and_nulls_last(self):
        self.client.post(
            "/api/archives",
            json_body={
                "url": "https://x.com/u/status/1",
                "twitter_id": "u1",
                "username": "u",
                "content": "No time",
                "tweet_created_at": None,
            },
        )
        self.client.post(
            "/api/archives",
            json_body={
                "url": "https://x.com/u/status/2",
                "twitter_id": "u1",
                "username": "u",
                "content": "Older",
                "tweet_created_at": "2026-01-01T00:00:00Z",
            },
        )
        self.client.post(
            "/api/archives",
            json_body={
                "url": "https://x.com/u/status/3",
                "twitter_id": "u1",
                "username": "u",
                "content": "Newest",
                "tweet_created_at": "2026-09-01T00:00:00Z",
            },
        )

        tl = self.client.get("/api/timeline").json()
        self.assertEqual([item["content"] for item in tl], ["Newest", "Older", "No time"])

    def test_media_upload_validation_limit_and_spoiler(self):
        archive = self.client.post(
            "/api/archives",
            json_body={
                "url": "https://x.com/m/status/500",
                "twitter_id": "m1",
                "username": "media_user",
                "content": "With media",
            },
        ).json()
        aid = archive["id"]

        # Upload PNG image
        img_resp = self.client.post(
            f"/api/archives/{aid}/media/upload",
            files={"file": ("photo.png", make_png_bytes(320, 180), "image/png")},
        )
        self.assertEqual(img_resp.status_code, 200)
        img = img_resp.json()
        self.assertEqual(img["media_type"], "image")
        self.assertEqual(img["width"], 320)
        self.assertEqual(img["height"], 180)
        self.assertTrue(img["spoiler"])
        self.assertTrue((self.temp_dir / img["file_path"]).exists())

        # Upload MP4 video
        vid_resp = self.client.post(
            f"/api/archives/{aid}/media/upload",
            files={"file": ("clip.mp4", make_mp4_header_bytes(), "video/mp4")},
        )
        self.assertEqual(vid_resp.status_code, 200)
        vid = vid_resp.json()
        self.assertEqual(vid["media_type"], "video")

        # Reject unsupported txt file
        bad = self.client.post(
            f"/api/archives/{aid}/media/upload",
            files={"file": ("notes.txt", b"hello world", "text/plain")},
        )
        self.assertEqual(bad.status_code, 400)

        # Toggle spoiler explicitly and implicitly
        sp1 = self.client.patch(f"/api/media/{img['id']}/spoiler", json_body={"spoiler": False})
        self.assertEqual(sp1.status_code, 200)
        self.assertFalse(sp1.json()["spoiler"])
        sp2 = self.client.patch(f"/api/media/{img['id']}/spoiler")
        self.assertTrue(sp2.json()["spoiler"])

        # Fill up to MAX_MEDIA_PER_ARCHIVE (20) media, then verify the 21st is rejected
        max_media = self.config_mod.MAX_MEDIA_PER_ARCHIVE
        self.assertEqual(max_media, 20)
        tiny_png = make_png_bytes(10, 10)
        for idx in range(max_media - 2):
            r = self.client.post(
                f"/api/archives/{aid}/media/upload",
                files={"file": (f"extra_{idx}.png", tiny_png, "image/png")},
            )
            self.assertEqual(r.status_code, 200)

        over_limit = self.client.post(
            f"/api/archives/{aid}/media/upload",
            files={"file": ("over_limit.png", tiny_png, "image/png")},
        )
        self.assertEqual(over_limit.status_code, 400)

        # Delete archive removes media file from disk
        del_resp = self.client.delete(f"/api/archives/{aid}")
        self.assertEqual(del_resp.status_code, 200)
        self.assertFalse((self.temp_dir / img["file_path"]).exists())
        self.assertEqual(self.client.get(f"/api/archives/{aid}").status_code, 404)

    def test_real_video_thumbnail_generation(self):
        ffmpeg = self.storage_mod._find_ffmpeg()
        self.assertIsNotNone(ffmpeg, "FFmpeg must be available for video thumbnail extraction")

        sample_mp4 = self.temp_dir / "sample_real.mp4"
        proc = subprocess.run(
            [
                ffmpeg,
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=0x1d9bf0:s=160x120:d=1",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                str(sample_mp4),
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            timeout=30,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", errors="ignore"))
        video_bytes = sample_mp4.read_bytes()

        archive = self.client.post(
            "/api/archives",
            json_body={
                "url": "https://x.com/vid/status/888001",
                "twitter_id": "vid_u1",
                "username": "videomaker",
                "content": "Video clip with generated thumbnail",
            },
        ).json()
        aid = archive["id"]

        resp = self.client.post(
            f"/api/archives/{aid}/media/upload",
            files={"file": ("demo.mp4", video_bytes, "video/mp4")},
        )
        self.assertEqual(resp.status_code, 200)
        media = resp.json()
        self.assertEqual(media["media_type"], "video")
        self.assertIsNotNone(media["thumbnail_path"])
        self.assertTrue(media["thumbnail_path"].startswith("storage/thumbnails/"))
        self.assertEqual(media["width"], 160)
        self.assertEqual(media["height"], 120)

        video_file = self.temp_dir / media["file_path"]
        thumb_file = self.temp_dir / media["thumbnail_path"]
        self.assertTrue(video_file.exists())
        self.assertTrue(thumb_file.exists())
        self.assertEqual(thumb_file.read_bytes()[:3], b"\xff\xd8\xff")

        # Deleting media removes both video and generated thumbnail
        del_resp = self.client.delete(f"/api/media/{media['id']}")
        self.assertEqual(del_resp.status_code, 200)
        self.assertFalse(video_file.exists())
        self.assertFalse(thumb_file.exists())

    def test_tags_comments_search_and_import(self):
        imp = self.client.post(
            "/api/archives/import",
            json_body={
                "url": "https://x.com/dev/status/9001",
                "twitter_id": "dev_9001",
                "username": "devhero",
                "display_name": "Dev Hero",
                "content": "FastAPI + React Carousel rocks!",
                "tweet_created_at": "2026-10-01T12:00:00Z",
                "tags": ["Python", "React", "Python"],
                "comments": ["Great reference tweet"],
            },
        )
        self.assertEqual(imp.status_code, 200)
        archive = imp.json()
        aid = archive["id"]
        self.assertEqual(len(archive["tags"]), 2)

        # Duplicate tag add is idempotent
        t_dup = self.client.post(f"/api/archives/{aid}/tags", json_body={"name": "#Python"})
        self.assertEqual(t_dup.status_code, 200)
        self.assertEqual(len(self.client.get(f"/api/archives/{aid}/tags").json()), 2)

        # Comment CRUD
        comments = self.client.get(f"/api/archives/{aid}/comments").json()
        self.assertEqual(len(comments), 1)
        cid = comments[0]["id"]
        upd = self.client.patch(f"/api/comments/{cid}", json_body={"content": "Updated note"})
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.json()["content"], "Updated note")

        # Search filters
        s_kw = self.client.get("/api/search", params={"keyword": "carousel"}).json()
        self.assertEqual(len(s_kw), 1)
        s_tag = self.client.get("/api/search", params={"tag": "react"}).json()
        self.assertEqual(len(s_tag), 1)
        s_cmt = self.client.get("/api/search", params={"comment": "Updated"}).json()
        self.assertEqual(len(s_cmt), 1)
        s_author = self.client.get("/api/search", params={"author": "Dev Hero"}).json()
        self.assertEqual(len(s_author), 1)
        s_none = self.client.get("/api/search", params={"media_type": "video"}).json()
        self.assertEqual(len(s_none), 0)

        # Delete comment & tag
        self.assertEqual(self.client.delete(f"/api/comments/{cid}").status_code, 200)
        self.assertEqual(self.client.delete(f"/api/comments/{cid}").status_code, 404)
        tag_id = archive["tags"][0]["id"]
        self.assertEqual(self.client.delete(f"/api/archives/{aid}/tags/{tag_id}").status_code, 200)

    def test_legacy_sqlite_migration(self):
        from app.migrations import run_startup_migrations

        legacy_db = self.temp_dir / "legacy.db"
        conn = sqlite3.connect(legacy_db)
        conn.executescript(
            """
            CREATE TABLE users (
                id INTEGER PRIMARY KEY,
                twitter_id VARCHAR NOT NULL,
                username VARCHAR NOT NULL,
                display_name VARCHAR,
                avatar_path VARCHAR
            );
            CREATE TABLE archives (
                id INTEGER PRIMARY KEY,
                url VARCHAR UNIQUE,
                user_id INTEGER NOT NULL,
                content TEXT,
                tweet_created_at DATETIME,
                saved_at DATETIME
            );
            CREATE TABLE media (
                id INTEGER PRIMARY KEY,
                archive_id INTEGER,
                filename VARCHAR,
                file_path VARCHAR,
                thumbnail_path VARCHAR,
                media_type VARCHAR,
                size INTEGER,
                spoiler BOOLEAN
            );
            CREATE TABLE tags (
                id INTEGER PRIMARY KEY,
                name VARCHAR UNIQUE NOT NULL,
                created_at DATETIME
            );
            CREATE TABLE archive_tags (
                id INTEGER PRIMARY KEY,
                archive_id INTEGER NOT NULL,
                tag_id INTEGER NOT NULL,
                created_at DATETIME
            );
            INSERT INTO users VALUES (1, '', 'elonmusk', 'Elon', 'storage/avatars/user_1.png');
            INSERT INTO users VALUES (2, '123456', 'dup1', 'Dup 1', NULL);
            INSERT INTO users VALUES (3, '123456', 'dup2', 'Dup 2', NULL);
            INSERT INTO archives VALUES (1, 'https://x.com/elonmusk/status/777888', 1, 'hi', NULL, '2026-08-30 10:00:00');
            INSERT INTO archives VALUES (2, 'https://x.com/dup2/status/999000', 3, 'dup user archive', NULL, '2026-08-30 11:00:00');
            INSERT INTO media VALUES (1, 1, 'a.png', 'storage/media/a.png', NULL, 'image/png', 100, 1);
            INSERT INTO tags VALUES (1, 'ai', '2026-08-30 10:00:00');
            INSERT INTO archive_tags VALUES (1, 1, 1, '2026-08-30 10:00:00');
            INSERT INTO archive_tags VALUES (2, 1, 1, '2026-08-30 10:00:00');
            """
        )
        conn.commit()
        conn.close()

        leg_engine = create_engine(f"sqlite:///{legacy_db.as_posix()}")
        run_startup_migrations(leg_engine)
        leg_engine.dispose()

        conn = sqlite3.connect(legacy_db)
        users = conn.execute("SELECT id, twitter_id FROM users ORDER BY id").fetchall()
        archives = conn.execute("SELECT id, tweet_id, user_id FROM archives ORDER BY id").fetchall()
        media = conn.execute("SELECT media_type FROM media").fetchall()
        atags = conn.execute("SELECT COUNT(*) FROM archive_tags").fetchone()[0]
        conn.close()

        self.assertEqual(users, [(1, "legacy_1"), (2, "123456")])
        self.assertEqual(archives, [(1, "777888", 1), (2, "999000", 2)])
        self.assertEqual(media, [("image",)])
        self.assertEqual(atags, 1)
        self.assertTrue((self.temp_dir / "legacy.db.bak").exists())

    def test_tweet_url_preview_and_parser_fallback(self):
        import app.tweet_parser as parser_mod

        # Invalid URLs rejected with 400
        bad = self.client.post("/api/import/preview", json_body={"url": "https://example.com/post/123"})
        self.assertEqual(bad.status_code, 400)

        fx_payload = {
            "code": 200,
            "message": "OK",
            "tweet": {
                "id": "1900000000000000123",
                "text": "Hello from FxTwitter!",
                "created_timestamp": 1756000000,
                "possibly_sensitive": True,
                "author": {
                    "id": "44196397",
                    "name": "Demo Author",
                    "screen_name": "demoauthor",
                    "avatar_url": "https://pbs.twimg.com/profile_images/1/demo.jpg",
                },
                "media": {
                    "all": [
                        {
                            "type": "photo",
                            "url": "https://pbs.twimg.com/media/demo1.jpg",
                            "width": 1200,
                            "height": 800,
                        },
                        {
                            "type": "video",
                            "url": "https://video.twimg.com/ext_tw_video/1/pu/vid/low.mp4",
                            "thumbnail_url": "https://pbs.twimg.com/ext_tw_video_thumb/1/img/thumb.jpg",
                            "width": 1280,
                            "height": 720,
                            "variants": [
                                {"bitrate": 832000, "content_type": "video/mp4", "url": "https://video.twimg.com/low.mp4"},
                                {"bitrate": 2176000, "content_type": "video/mp4", "url": "https://video.twimg.com/high.mp4"},
                            ],
                        },
                    ]
                },
            },
        }

        with patch.object(parser_mod, "_fetch_json", return_value=fx_payload):
            resp = self.client.post(
                "/api/import/preview",
                json_body={"url": "https://x.com/demoauthor/status/1900000000000000123?s=20"},
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertFalse(data["already_archived"])
            self.assertEqual(data["parser_source"], "fxtwitter")
            self.assertEqual(data["tweet_id"], "1900000000000000123")
            self.assertEqual(data["twitter_id"], "44196397")
            self.assertEqual(data["username"], "demoauthor")
            self.assertTrue(data["possibly_sensitive"])
            self.assertEqual(len(data["media"]), 2)
            self.assertEqual(data["media"][0]["media_type"], "image")
            self.assertEqual(data["media"][1]["media_type"], "video")
            self.assertEqual(data["media"][1]["url"], "https://video.twimg.com/high.mp4")

        # Fallback to X Syndication when FxTwitter fails
        synd_payload = {
            "id_str": "1900000000000000456",
            "text": "Fallback from syndication",
            "created_at": "2026-08-25T08:00:00.000Z",
            "user": {
                "id_str": "55555",
                "screen_name": "fallback_user",
                "name": "Fallback User",
                "profile_image_url_https": "https://pbs.twimg.com/profile_images/2/fb_normal.jpg",
            },
            "mediaDetails": [
                {
                    "type": "photo",
                    "media_url_https": "https://pbs.twimg.com/media/fb.jpg",
                    "original_info": {"width": 640, "height": 480},
                }
            ],
        }

        def fake_fetch(url: str):
            if "fxtwitter.com" in url:
                raise parser_mod.TweetParserError("FxTwitter temporarily down")
            return synd_payload

        with patch.object(parser_mod, "_fetch_json", side_effect=fake_fetch):
            resp2 = self.client.post(
                "/api/import/preview",
                json_body={"url": "https://twitter.com/fallback_user/status/1900000000000000456"},
            )
            self.assertEqual(resp2.status_code, 200)
            d2 = resp2.json()
            self.assertEqual(d2["parser_source"], "syndication")
            self.assertEqual(d2["avatar_url"], "https://pbs.twimg.com/profile_images/2/fb_400x400.jpg")
            self.assertEqual(len(d2["media"]), 1)

        # Save the archive, then verify preview hits local duplicate cache immediately
        saved = self.client.post(
            "/api/archives",
            json_body={
                "url": "https://x.com/fallback_user/status/1900000000000000456",
                "twitter_id": "55555",
                "username": "fallback_user",
                "content": "Fallback from syndication",
            },
        ).json()
        with patch.object(parser_mod, "_fetch_json", side_effect=AssertionError("Should not call upstream")):
            dup_preview = self.client.post(
                "/api/import/preview",
                json_body={"url": "https://x.com/i/status/1900000000000000456"},
            )
            self.assertEqual(dup_preview.status_code, 200)
            dp = dup_preview.json()
            self.assertTrue(dp["already_archived"])
            self.assertEqual(dp["existing_archive_id"], saved["id"])
            self.assertEqual(dp["parser_source"], "local_archive")

    def test_atomic_import_rollback_and_media_proxy_security(self):
        # SSRF protection on preview media proxy
        for blocked_url in (
            "http://127.0.0.1:8000/api/health",
            "https://example.com/photo.png",
            "http://pbs.twimg.com/media/insecure.jpg",
            "file:///etc/passwd",
        ):
            r = self.client.get("/api/import/media-proxy", params={"url": blocked_url})
            self.assertEqual(r.status_code, 400, f"Expected 400 for {blocked_url}")

        # Atomic rollback: 1st media downloads, 2nd fails -> zero DB rows and temp file cleaned
        png_bytes = make_png_bytes(80, 60)
        first_saved_path = self.test_storage / "media" / "tmp_atomic_1.png"
        first_saved_path.write_bytes(png_bytes)

        call_count = {"n": 0}

        def fake_download(url: str, *, is_avatar: bool = False, user_id=None, fallback_thumbnail_url=None):
            call_count["n"] += 1
            if call_count["n"] == 1:
                return self.storage_mod.SavedMediaInfo(
                    filename="tmp_atomic_1.png",
                    file_path="storage/media/tmp_atomic_1.png",
                    thumbnail_path=None,
                    media_type="image",
                    size=len(png_bytes),
                    width=80,
                    height=60,
                )
            raise self.storage_mod.StorageValidationError("Simulated second media failure")

        with patch.object(self.main_mod, "download_remote_file", side_effect=fake_download):
            fail_resp = self.client.post(
                "/api/archives/import",
                json_body={
                    "url": "https://x.com/atomic/status/99112233",
                    "twitter_id": "atomic_user_1",
                    "username": "atomic",
                    "content": "Should roll back",
                    "media": [
                        {"url": "https://pbs.twimg.com/media/1.png", "spoiler": True},
                        {"url": "https://pbs.twimg.com/media/2.png", "spoiler": True},
                    ],
                },
            )
            self.assertEqual(fail_resp.status_code, 400)

        self.assertFalse(first_saved_path.exists())
        self.assertEqual(len(self.client.get("/api/archives").json()), 0)
        self.assertEqual(len(self.client.get("/api/users").json()), 0)

    def test_avatar_dedup_update_and_user_profile_history_search(self):
        avatar_v1_bytes = make_png_bytes(32, 32)
        avatar_v2_bytes = make_png_bytes(48, 48)
        download_calls: list[str] = []

        def fake_download(url: str, *, is_avatar: bool = False, user_id=None, fallback_thumbnail_url=None):
            download_calls.append(url)
            self.config_mod.ensure_storage_dirs()
            if "v1" in url:
                raw = avatar_v1_bytes
            else:
                raw = avatar_v2_bytes
            name = f"av_{len(download_calls)}.png"
            dest = self.test_storage / "avatars" / name
            dest.write_bytes(raw)
            return self.storage_mod.SavedMediaInfo(
                filename=name,
                file_path=f"storage/avatars/{name}",
                thumbnail_path=None,
                media_type="image",
                size=len(raw),
                width=32,
                height=32,
            )

        with patch.object(self.main_mod, "download_remote_file", side_effect=fake_download):
            # 1. Initial archive downloads v1 avatar
            r1 = self.client.post(
                "/api/archives/import",
                json_body={
                    "url": "https://x.com/old_handle/status/70001",
                    "twitter_id": "hist_user_1",
                    "username": "old_handle",
                    "display_name": "Old Nick",
                    "avatar_url": "https://pbs.twimg.com/profile_images/v1.png",
                    "content": "Post 1 under old identity",
                },
            )
            self.assertEqual(r1.status_code, 200)
            a1 = r1.json()
            uid = a1["user"]["id"]
            v1_path = a1["user"]["avatar_path"]
            self.assertEqual(len(download_calls), 1)
            self.assertTrue((self.temp_dir / v1_path).exists())

            # 2. Second archive with SAME avatar_url must skip avatar download
            r2 = self.client.post(
                "/api/archives/import",
                json_body={
                    "url": "https://x.com/old_handle/status/70002",
                    "twitter_id": "hist_user_1",
                    "username": "old_handle",
                    "display_name": "Old Nick",
                    "avatar_url": "https://pbs.twimg.com/profile_images/v1.png",
                    "content": "Post 2 same avatar",
                },
            )
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(len(download_calls), 1)
            self.assertEqual(r2.json()["user"]["avatar_path"], v1_path)

            # 3. Third archive: author changed username, display_name, AND avatar -> downloads v2 and keeps v1 on disk
            r3 = self.client.post(
                "/api/archives/import",
                json_body={
                    "url": "https://x.com/new_handle/status/70003",
                    "twitter_id": "hist_user_1",
                    "username": "new_handle",
                    "display_name": "New Nick",
                    "avatar_url": "https://pbs.twimg.com/profile_images/v2.png",
                    "content": "Post 3 after full rebrand",
                },
            )
            self.assertEqual(r3.status_code, 200)
            v2_path = r3.json()["user"]["avatar_path"]
            self.assertEqual(len(download_calls), 2)
            self.assertNotEqual(v2_path, v1_path)
            self.assertTrue((self.temp_dir / v1_path).exists())
            self.assertTrue((self.temp_dir / v2_path).exists())

            # 4. Fourth archive: different URL but identical image bytes -> deduped by SHA-256
            r4 = self.client.post(
                "/api/archives/import",
                json_body={
                    "url": "https://x.com/new_handle/status/70004",
                    "twitter_id": "hist_user_1",
                    "username": "new_handle",
                    "display_name": "New Nick",
                    "avatar_url": "https://pbs.twimg.com/profile_images/v2_cdn_alias.png",
                    "content": "Post 4 same avatar bytes via alias URL",
                },
            )
            self.assertEqual(r4.status_code, 200)
            self.assertEqual(r4.json()["user"]["avatar_path"], v2_path)

        # Profile history contains both snapshots (newest first)
        hist = self.client.get(f"/api/users/{uid}/history").json()
        self.assertEqual(len(hist), 2)
        self.assertEqual(hist[0]["username"], "new_handle")
        self.assertEqual(hist[0]["display_name"], "New Nick")
        self.assertEqual(hist[0]["avatar_path"], v2_path)
        self.assertEqual(hist[1]["username"], "old_handle")
        self.assertEqual(hist[1]["display_name"], "Old Nick")
        self.assertEqual(hist[1]["avatar_path"], v1_path)

        # Searching by OLD or NEW username/display_name returns ALL 4 archives
        for q in ("old_handle", "Old Nick", "new_handle", "New Nick"):
            found = self.client.get("/api/search", params={"author": q}).json()
            self.assertEqual(len(found), 4, f"Expected all 4 archives when searching author={q!r}")

        # Timeline filtering by old_handle or user_id returns ALL 4 archives
        tl_old = self.client.get("/api/timeline", params={"author": "old_handle"}).json()
        self.assertEqual(len(tl_old), 4)
        tl_uid = self.client.get("/api/timeline", params={"user_id": uid}).json()
        self.assertEqual(len(tl_uid), 4)

    def test_ssrf_validation_tun_fake_ip_and_preview_small_url(self):
        import ipaddress
        from app.http_client import UnsafeURLError, _is_ip_allowed, validate_outbound_url
        from app.storage import _to_preview_thumbnail_url

        for unsafe in (
            "http://127.0.0.1:8000/api/health",
            "http://localhost/secret",
            "http://192.168.1.1/admin",
            "http://10.0.0.1/internal",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::1]/loopback",
            "https://user:pass@pbs.twimg.com/media/a.jpg",
            "file:///etc/passwd",
        ):
            with self.assertRaises(UnsafeURLError, msg=f"Should reject {unsafe}"):
                validate_outbound_url(unsafe)

        # Clash TUN fake-IP and public IP allowed; private/loopback/mapped loopback rejected
        self.assertTrue(_is_ip_allowed(ipaddress.ip_address("198.18.0.67")))
        self.assertTrue(_is_ip_allowed(ipaddress.ip_address("1.1.1.1")))
        for bad_ip in ("127.0.0.1", "10.0.0.2", "172.16.0.1", "192.168.0.5", "169.254.169.254", "::1", "::ffff:127.0.0.1"):
            self.assertFalse(_is_ip_allowed(ipaddress.ip_address(bad_ip)), f"Should block IP {bad_ip}")

        # Preview media URL automatically uses 'small' variant for X media CDN
        self.assertEqual(
            _to_preview_thumbnail_url("https://pbs.twimg.com/media/AbCdEf.jpg"),
            "https://pbs.twimg.com/media/AbCdEf.jpg?name=small",
        )
        self.assertEqual(
            _to_preview_thumbnail_url("https://pbs.twimg.com/profile_images/1/av.jpg"),
            "https://pbs.twimg.com/profile_images/1/av.jpg",
        )

    def test_milestone_2c_library_edit_comment_history_export_and_audit(self):
        # Create 3 archives by same author (with a username change) to test pagination & stats
        a1 = self.client.post(
            "/api/archives/import",
            json_body={
                "url": "https://x.com/alpha/status/81001",
                "twitter_id": "u_2c_1",
                "username": "alpha",
                "display_name": "Alpha",
                "content": "Post 1",
                "tweet_created_at": "2026-08-01T10:00:00Z",
                "tags": ["AI", "Design"],
                "comments": ["First note v1"],
            },
        ).json()
        a2 = self.client.post(
            "/api/archives/import",
            json_body={
                "url": "https://x.com/alpha_v2/status/81002",
                "twitter_id": "u_2c_1",
                "username": "alpha_v2",
                "display_name": "Alpha V2",
                "content": "Post 2",
                "tweet_created_at": "2026-08-02T10:00:00Z",
                "tags": ["AI"],
            },
        ).json()
        a3 = self.client.post(
            "/api/archives",
            json_body={
                "url": "https://x.com/beta/status/81003",
                "twitter_id": "u_2c_2",
                "username": "beta",
                "content": "Post 3",
                "tweet_created_at": "2026-08-03T10:00:00Z",
            },
        ).json()

        # 1. Timeline pagination + X-Total-Count header
        p1 = self.client.get("/api/timeline", params={"limit": 2, "offset": 0})
        self.assertEqual(p1.status_code, 200)
        self.assertEqual(p1.headers.get("x-total-count"), "3")
        self.assertEqual(len(p1.json()), 2)
        p2 = self.client.get("/api/timeline", params={"limit": 2, "offset": 2})
        self.assertEqual(p2.headers.get("x-total-count"), "3")
        self.assertEqual(len(p2.json()), 1)

        # 2. Edit Archive content & tweet_created_at
        edited = self.client.patch(
            f"/api/archives/{a1['id']}",
            json_body={
                "content": "Post 1 (edited)",
                "tweet_created_at": "2026-08-05T12:30:00Z",
            },
        )
        self.assertEqual(edited.status_code, 200)
        self.assertEqual(edited.json()["content"], "Post 1 (edited)")
        self.assertIn("2026-08-05", edited.json()["tweet_created_at"])

        cleared = self.client.patch(
            f"/api/archives/{a3['id']}",
            json_body={"clear_tweet_created_at": True},
        )
        self.assertEqual(cleared.status_code, 200)
        self.assertIsNone(cleared.json()["tweet_created_at"])

        # 3. Comment modification history
        comments = self.client.get(f"/api/archives/{a1['id']}/comments").json()
        cid = comments[0]["id"]
        self.assertEqual(comments[0]["history"], [])

        u1 = self.client.patch(f"/api/comments/{cid}", json_body={"content": "First note v2"}).json()
        self.assertEqual(len(u1["history"]), 1)
        self.assertEqual(u1["history"][0]["content"], "First note v1")

        u2 = self.client.patch(f"/api/comments/{cid}", json_body={"content": "First note v3"}).json()
        self.assertEqual(len(u2["history"]), 2)
        self.assertEqual([h["content"] for h in u2["history"]], ["First note v2", "First note v1"])

        hist_api = self.client.get(f"/api/comments/{cid}/history").json()
        self.assertEqual([h["content"] for h in hist_api], ["First note v2", "First note v1"])

        # 4. User & Tag Library stats, rename, conflict, delete
        u_stats = self.client.get("/api/users/stats").json()
        self.assertEqual(u_stats[0]["username"], "alpha_v2")
        self.assertEqual(u_stats[0]["archive_count"], 2)
        self.assertEqual(u_stats[0]["previous_usernames"], ["alpha"])

        t_stats = self.client.get("/api/tags/stats").json()
        self.assertEqual(t_stats[0]["name"], "AI")
        self.assertEqual(t_stats[0]["archive_count"], 2)
        ai_tag_id = t_stats[0]["id"]
        design_tag_id = t_stats[1]["id"]

        # Conflict on duplicate rename -> 409
        self.assertEqual(
            self.client.patch(f"/api/tags/{design_tag_id}", json_body={"name": "AI"}).status_code,
            409,
        )
        # Valid rename -> 200
        renamed = self.client.patch(f"/api/tags/{ai_tag_id}", json_body={"name": "LLM"})
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.json()["name"], "LLM")

        # Global tag delete
        self.assertEqual(self.client.delete(f"/api/tags/{design_tag_id}").status_code, 200)
        self.assertEqual(len(self.client.get("/api/tags/stats").json()), 1)

        # 5. Media SHA-256 duplicate detection, storage audit, and orphan cleanup
        same_png = make_png_bytes(40, 40)
        m1 = self.client.post(
            f"/api/archives/{a1['id']}/media/upload",
            files={"file": ("dup1.png", same_png, "image/png")},
        ).json()
        m2 = self.client.post(
            f"/api/archives/{a2['id']}/media/upload",
            files={"file": ("dup2.png", same_png, "image/png")},
        ).json()
        self.assertIsNotNone(m1["sha256"])
        self.assertEqual(m1["sha256"], m2["sha256"])

        orphan_file = self.test_storage / "media" / "orphan_leftover.png"
        orphan_file.write_bytes(b"orphan-bytes")

        audit = self.client.get("/api/storage/audit").json()
        self.assertEqual(len(audit["duplicate_media_groups"]), 1)
        self.assertEqual(audit["duplicate_media_groups"][0]["count"], 2)
        self.assertEqual([o["path"] for o in audit["orphan_files"]], ["storage/media/orphan_leftover.png"])
        self.assertEqual(audit["missing_files"], [])

        cleaned = self.client.post("/api/storage/cleanup-orphans").json()
        self.assertEqual(cleaned["deleted_count"], 1)
        self.assertFalse(orphan_file.exists())
        self.assertTrue((self.temp_dir / m1["file_path"]).exists())

        # 6. JSON backup export
        exp = self.client.get("/api/export/json")
        self.assertEqual(exp.status_code, 200)
        self.assertIn("attachment; filename=", exp.headers.get("content-disposition", ""))
        bundle = exp.json()
        self.assertEqual(bundle["stats"]["archives"], 3)
        self.assertEqual(bundle["stats"]["media"], 2)
        self.assertEqual(bundle["stats"]["comments"], 1)
        a1_exported = next(x for x in bundle["archives"] if x["id"] == a1["id"])
        self.assertEqual(len(a1_exported["comments"][0]["history"]), 2)
        self.assertEqual(a1_exported["media"][0]["sha256"], m1["sha256"])

        # 7. Local-only archive lookup endpoint (used by browser extension for locked tweets)
        lk_hit = self.client.get("/api/archives/lookup", params={"tweet_id": "81001"}).json()
        self.assertEqual(lk_hit, {"exists": True, "archive_id": a1["id"]})
        lk_url = self.client.get("/api/archives/lookup", params={"url": "https://x.com/i/status/81002"}).json()
        self.assertEqual(lk_url, {"exists": True, "archive_id": a2["id"]})
        lk_miss = self.client.get("/api/archives/lookup", params={"tweet_id": "9999999999"}).json()
        self.assertEqual(lk_miss, {"exists": False, "archive_id": None})
        self.assertEqual(self.client.get("/api/archives/lookup").status_code, 400)

    def test_phase3_fts5_favorite_pin_gallery_tco_batch_and_restore(self):
        import app.tweet_parser as parser_mod

        # 1. t.co expansion in FxTwitter & Syndication parsers
        fx_with_tco = {
            "code": 200,
            "tweet": {
                "id": "900111",
                "text": "Check https://t.co/abc123 now",
                "raw_text": {
                    "text": "Check https://t.co/abc123 now https://t.co/med999",
                    "facets": [
                        {"type": "url", "original": "https://t.co/abc123", "replacement": "https://example.org/docs"},
                        {"type": "media", "original": "https://t.co/med999"},
                    ],
                },
                "author": {"id": "u_tco", "screen_name": "tcouser", "name": "Tco User"},
            },
        }
        with patch.object(parser_mod, "_fetch_json", return_value=fx_with_tco):
            prev = self.client.post(
                "/api/import/preview",
                json_body={"url": "https://x.com/tcouser/status/900111"},
            ).json()
            self.assertEqual(prev["content"], "Check https://example.org/docs now")

            # Also verify one-step /api/import/from-url
            imp = self.client.post(
                "/api/import/from-url",
                json_body={
                    "url": "https://x.com/tcouser/status/900111",
                    "tags": ["Docs"],
                    "spoiler": True,
                },
            )
            self.assertEqual(imp.status_code, 200)
            self.assertEqual(imp.json()["content"], "Check https://example.org/docs now")
            # Duplicate via from-url returns 409
            dup = self.client.post(
                "/api/import/from-url",
                json_body={"url": "https://x.com/tcouser/status/900111"},
            )
            self.assertEqual(dup.status_code, 409)

        # 2. Favorite, Pin, FTS5 multi-keyword (EN + CJK + short token), and Gallery
        a1 = self.client.post(
            "/api/archives/import",
            json_body={
                "url": "https://x.com/dev/status/91001",
                "twitter_id": "p3_u1",
                "username": "dev1",
                "content": "Building a local FastAPI AI personal archive 个人归档系统 with React Carousel",
                "tweet_created_at": "2026-01-01T00:00:00Z",
                "tags": ["Art"],
                "comments": ["Note v1"],
            },
        ).json()
        a2 = self.client.post(
            "/api/archives/import",
            json_body={
                "url": "https://x.com/dev/status/91002",
                "twitter_id": "p3_u1",
                "username": "dev1",
                "content": "Second post without carousel",
                "tweet_created_at": "2026-09-01T00:00:00Z",
            },
        ).json()

        # Upload image to a1 and video to a2
        self.client.post(
            f"/api/archives/{a1['id']}/media/upload",
            files={"file": ("art.png", make_png_bytes(100, 80), "image/png")},
        )
        self.client.post(
            f"/api/archives/{a2['id']}/media/upload",
            files={"file": ("clip.mp4", make_mp4_header_bytes(), "video/mp4")},
        )

        # Pin and favorite the older post a1 -> must appear FIRST in timeline
        patched = self.client.patch(
            f"/api/archives/{a1['id']}",
            json_body={"is_favorite": True, "is_pinned": True},
        )
        self.assertEqual(patched.status_code, 200)
        self.assertTrue(patched.json()["is_favorite"])
        self.assertTrue(patched.json()["is_pinned"])

        tl_all = self.client.get("/api/timeline").json()
        self.assertEqual(tl_all[0]["id"], a1["id"])
        tl_fav = self.client.get("/api/timeline", params={"favorite_only": "true"}).json()
        self.assertEqual([x["id"] for x in tl_fav], [a1["id"]])

        # FTS5 multi-keyword (out-of-order English + short 2-char token + CJK substring)
        s_multi = self.client.get("/api/search", params={"keyword": "carousel fastapi AI"}).json()
        self.assertEqual([x["id"] for x in s_multi], [a1["id"]])
        s_cjk = self.client.get("/api/search", params={"keyword": "归档系统"}).json()
        self.assertEqual([x["id"] for x in s_cjk], [a1["id"]])
        s_fav = self.client.get("/api/search", params={"favorite_only": "true"}).json()
        self.assertEqual([x["id"] for x in s_fav], [a1["id"]])

        # FTS5 stays in sync after editing archive content
        self.client.patch(
            f"/api/archives/{a2['id']}",
            json_body={"content": "Updated with QuantumWidget keyword"},
        )
        s_upd = self.client.get("/api/search", params={"keyword": "QuantumWidget"}).json()
        self.assertEqual([x["id"] for x in s_upd], [a2["id"]])

        # Gallery pagination & filters
        g_all = self.client.get("/api/gallery")
        self.assertEqual(g_all.status_code, 200)
        self.assertEqual(g_all.headers.get("x-total-count"), "2")
        g_img = self.client.get("/api/gallery", params={"media_type": "image", "favorite_only": "true"})
        self.assertEqual(g_img.headers.get("x-total-count"), "1")
        self.assertEqual(g_img.json()[0]["archive_id"], a1["id"])
        g_vid = self.client.get("/api/gallery", params={"media_type": "video"})
        self.assertEqual(g_vid.headers.get("x-total-count"), "1")
        self.assertEqual(g_vid.json()[0]["archive_id"], a2["id"])

        # 3. Export -> wipe DB -> idempotent restore via POST /api/backup/restore
        # Edit comment on a1 so comment_history is non-empty in backup
        cid = self.client.get(f"/api/archives/{a1['id']}/comments").json()[0]["id"]
        self.client.patch(f"/api/comments/{cid}", json_body={"content": "Note v2"})

        backup_bytes = self.client.get("/api/export/json").content

        # Wipe database cleanly
        self.db_mod.Base.metadata.drop_all(bind=self.engine)
        self.db_mod.Base.metadata.create_all(bind=self.engine)
        self.assertEqual(len(self.client.get("/api/archives").json()), 0)

        # First restore recreates everything
        res1 = self.client.post(
            "/api/backup/restore",
            files={"file": ("backup.json", backup_bytes, "application/json")},
        )
        self.assertEqual(res1.status_code, 200)
        summary1 = res1.json()
        self.assertEqual(summary1["archives_created"], 3)
        self.assertEqual(summary1["archives_skipped"], 0)
        self.assertEqual(summary1["media_records_created"], 2)
        self.assertEqual(summary1["comments_created"], 1)

        # Restored favorite/pin, FTS5 search, and comment history all work
        restored_fav = self.client.get("/api/timeline", params={"favorite_only": "true"}).json()
        self.assertEqual(len(restored_fav), 1)
        self.assertTrue(restored_fav[0]["is_pinned"])
        self.assertEqual(
            len(self.client.get("/api/search", params={"keyword": "QuantumWidget"}).json()),
            1,
        )
        restored_cmts = self.client.get(f"/api/archives/{restored_fav[0]['id']}/comments").json()
        self.assertEqual(restored_cmts[0]["content"], "Note v2")
        self.assertEqual(len(restored_cmts[0]["history"]), 1)

        # Second restore is 100% idempotent
        res2 = self.client.post(
            "/api/backup/restore",
            files={"file": ("backup.json", backup_bytes, "application/json")},
        )
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2.json()["archives_created"], 0)
        self.assertEqual(res2.json()["archives_skipped"], 3)


if __name__ == "__main__":
    unittest.main()
