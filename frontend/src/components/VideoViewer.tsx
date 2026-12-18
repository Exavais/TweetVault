import { useState } from "react";
import type { Media } from "../types/tweet";
import { getStorageUrl } from "../utils/media";

interface VideoViewerProps {
  media: Media;
}

export default function VideoViewer({ media }: VideoViewerProps) {
  const [loadError, setLoadError] = useState(false);
  const videoUrl = getStorageUrl(media.file_path);
  const posterUrl = getStorageUrl(media.thumbnail_path);

  if (!videoUrl || loadError) {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          padding: 28,
          borderRadius: 12,
          background: "rgba(255,255,255,0.08)",
          color: "#fff",
          textAlign: "center",
        }}
      >
        <div style={{ fontWeight: 600, marginBottom: 6 }}>
          Unable to play video
        </div>
        <div style={{ fontSize: 13, opacity: 0.75 }}>{media.filename}</div>
      </div>
    );
  }

  return (
    <video
      key={media.id}
      className="viewer-video"
      src={videoUrl}
      poster={posterUrl ?? undefined}
      controls
      autoPlay
      playsInline
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onError={() => setLoadError(true)}
    />
  );
}
