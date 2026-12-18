import { useState } from "react";
import type { Media } from "../types/tweet";
import { getStorageUrl, isVideoMedia } from "../utils/media";

interface MediaPreviewProps {
  media: Media;
  mode: "single" | "carousel";
  onOpen: () => void;
  onDimensionsKnown?: (width: number, height: number) => void;
}

export default function MediaPreview({
  media,
  mode,
  onOpen,
  onDimensionsKnown,
}: MediaPreviewProps) {
  const spoilerKey = `${media.id}:${media.spoiler}`;
  const [hiddenOverride, setHiddenOverride] = useState<{
    key: string;
    value: boolean;
  } | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const hidden =
    hiddenOverride && hiddenOverride.key === spoilerKey
      ? hiddenOverride.value
      : media.spoiler;

  const isVideo = isVideoMedia(media);
  const imageSrc = isVideo
    ? getStorageUrl(media.thumbnail_path)
    : getStorageUrl(media.file_path);
  const imgError = Boolean(imageSrc && failedSrc === imageSrc);

  function setHidden(next: boolean) {
    setHiddenOverride({ key: spoilerKey, value: next });
  }

  function handleActivate(e: React.MouseEvent) {
    e.stopPropagation();
    if (hidden) {
      setHidden(false);
      return;
    }
    onOpen();
  }

  function handleHide(e: React.MouseEvent) {
    e.stopPropagation();
    setHidden(true);
  }

  return (
    <div
      className={`media-preview ${mode}`}
      onClick={handleActivate}
      role="button"
      tabIndex={0}
      aria-label={
        hidden
          ? `Reveal spoiler for ${media.filename}`
          : `Open ${isVideo ? "video" : "image"} ${media.filename}`
      }
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          if (hidden) setHidden(false);
          else onOpen();
        }
      }}
    >
      {imageSrc && !imgError ? (
        <img
          className={`media-preview-img${hidden ? " blurred" : ""}`}
          src={imageSrc}
          alt={media.filename}
          loading="lazy"
          draggable={false}
          onLoad={(e) => {
            if (
              onDimensionsKnown &&
              e.currentTarget.naturalWidth > 0 &&
              e.currentTarget.naturalHeight > 0
            ) {
              onDimensionsKnown(
                e.currentTarget.naturalWidth,
                e.currentTarget.naturalHeight
              );
            }
          }}
          onError={() => setFailedSrc(imageSrc)}
        />
      ) : isVideo ? (
        <div className={`media-video-fallback${hidden ? " blurred" : ""}`}>
          <div className="media-video-play-icon" aria-hidden="true">
            ▶
          </div>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Video attachment</div>
          <div
            style={{
              fontSize: 12,
              opacity: 0.72,
              maxWidth: "90%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {media.filename}
          </div>
        </div>
      ) : (
        <div className="media-video-fallback">
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            Unable to load image
          </div>
          <div style={{ fontSize: 12, opacity: 0.72 }}>{media.filename}</div>
        </div>
      )}

      {isVideo && imageSrc && !imgError && !hidden && (
        <div className="media-video-badge" aria-hidden="true">
          <span>▶</span>
          <span>Video</span>
        </div>
      )}

      {hidden && (
        <div className="media-spoiler-overlay">
          <span className="media-spoiler-pill">Click to reveal</span>
        </div>
      )}

      {!hidden && (
        <button
          type="button"
          className="media-hide-btn"
          onClick={handleHide}
          aria-label="Hide media spoiler"
        >
          Hide
        </button>
      )}
    </div>
  );
}
