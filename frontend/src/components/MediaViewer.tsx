import { useCallback, useEffect } from "react";
import { createPortal } from "react-dom";
import type { Media } from "../types/tweet";
import { isVideoMedia } from "../utils/media";
import ImageViewer from "./ImageViewer";
import VideoViewer from "./VideoViewer";

interface MediaViewerProps {
  media: Media[];
  index: number;
  onChange: (index: number) => void;
  onClose: () => void;
}

export default function MediaViewer({
  media,
  index,
  onChange,
  onClose,
}: MediaViewerProps) {
  const current = media[index];
  const hasMultiple = media.length > 1;

  const goPrev = useCallback(() => {
    if (!hasMultiple) return;
    onChange(index - 1 < 0 ? media.length - 1 : index - 1);
  }, [hasMultiple, index, media.length, onChange]);

  const goNext = useCallback(() => {
    if (!hasMultiple) return;
    onChange(index + 1 >= media.length ? 0 : index + 1);
  }, [hasMultiple, index, media.length, onChange]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [goNext, goPrev, onClose]);

  if (!current) return null;

  const isVideo = isVideoMedia(current);

  const modal = (
    <div
      className="viewer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Media viewer: ${current.filename}`}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="viewer-topbar" onClick={(e) => e.stopPropagation()}>
        <div className="viewer-meta">
          <span className="viewer-counter">
            {index + 1} / {media.length}
          </span>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              padding: "3px 8px",
              borderRadius: 6,
              background: isVideo
                ? "rgba(29, 155, 240, 0.28)"
                : "rgba(255, 255, 255, 0.14)",
            }}
          >
            {isVideo ? "Video" : "Image"}
          </span>
          <span className="viewer-filename" title={current.filename}>
            {current.filename}
          </span>
        </div>

        <div className="viewer-controls">
          <button
            type="button"
            className="viewer-icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label="Close media viewer"
            title="Close (Esc)"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="viewer-stage">
        {hasMultiple && (
          <button
            type="button"
            className="viewer-arrow prev"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            aria-label="Previous media"
            title="Previous (←)"
          >
            ‹
          </button>
        )}

        {isVideo ? (
          <VideoViewer key={current.id} media={current} />
        ) : (
          <ImageViewer key={current.id} media={current} />
        )}

        {hasMultiple && (
          <button
            type="button"
            className="viewer-arrow next"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            aria-label="Next media"
            title="Next (→)"
          >
            ›
          </button>
        )}
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
