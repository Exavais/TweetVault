import { useCallback, useEffect, useRef, useState } from "react";
import type { Media } from "../types/tweet";
import MediaPreview from "./MediaPreview";
import MediaViewer from "./MediaViewer";

interface MediaGridProps {
  media: Media[];
}

export default function MediaGrid({ media }: MediaGridProps) {
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [activeSlide, setActiveSlide] = useState<number>(0);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);
  const [ratios, setRatios] = useState<Record<number, number>>({});

  const trackRef = useRef<HTMLDivElement | null>(null);
  const slideRefs = useRef<Array<HTMLDivElement | null>>([]);

  const updateScrollState = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;

    const { scrollLeft, scrollWidth, clientWidth } = track;
    setCanPrev(scrollLeft > 8);
    setCanNext(scrollLeft + clientWidth < scrollWidth - 8);

    // Find slide closest to left scroll edge
    let closest = 0;
    let bestDist = Infinity;
    slideRefs.current.forEach((slide, idx) => {
      if (!slide) return;
      const dist = Math.abs(slide.offsetLeft - scrollLeft);
      if (dist < bestDist) {
        bestDist = dist;
        closest = idx;
      }
    });
    setActiveSlide(closest);
  }, []);

  useEffect(() => {
    if (media.length <= 1) return;
    updateScrollState();
    const track = trackRef.current;
    if (!track) return;

    const ro = new ResizeObserver(() => updateScrollState());
    ro.observe(track);
    return () => ro.disconnect();
  }, [media.length, ratios, updateScrollState]);

  const scrollToSlide = useCallback((index: number) => {
    const track = trackRef.current;
    const target = slideRefs.current[index];
    if (!track || !target) return;
    track.scrollTo({
      left: target.offsetLeft,
      behavior: "smooth",
    });
  }, []);

  if (!media || media.length === 0) {
    return null;
  }

  // Single media: natural aspect ratio, full width, never collapses
  if (media.length === 1) {
    const item = media[0];
    return (
      <>
        <div className="media-single">
          <div className="media-single-frame">
            <MediaPreview
              media={item}
              mode="single"
              onOpen={() => setViewerIndex(0)}
            />
          </div>
        </div>

        {viewerIndex !== null && (
          <MediaViewer
            media={media}
            index={viewerIndex}
            onChange={setViewerIndex}
            onClose={() => setViewerIndex(null)}
          />
        )}
      </>
    );
  }

  // Multi-media (>1): X-style horizontal swipeable carousel
  return (
    <>
      <div className="media-carousel">
        <div
          ref={trackRef}
          className="media-carousel-track"
          onScroll={updateScrollState}
        >
          {media.map((m, idx) => {
            const knownRatio =
              ratios[m.id] ??
              (m.width && m.height ? m.width / m.height : undefined);
            // Clamp ratio to keep portrait & wide cards harmonious inside the carousel strip
            const clampedRatio = knownRatio
              ? Math.min(1.85, Math.max(0.68, knownRatio))
              : 1.15;

            return (
              <div
                key={m.id}
                ref={(el) => {
                  slideRefs.current[idx] = el;
                }}
                className="media-carousel-slide"
                style={{
                  aspectRatio: String(clampedRatio),
                }}
              >
                <MediaPreview
                  media={m}
                  mode="carousel"
                  onOpen={() => setViewerIndex(idx)}
                  onDimensionsKnown={(w, h) => {
                    const nextRatio = w / h;
                    setRatios((prev) =>
                      prev[m.id] && Math.abs(prev[m.id] - nextRatio) < 0.01
                        ? prev
                        : { ...prev, [m.id]: nextRatio }
                    );
                  }}
                />
              </div>
            );
          })}
        </div>

        {canPrev && (
          <button
            type="button"
            className="carousel-nav-btn prev"
            onClick={(e) => {
              e.stopPropagation();
              scrollToSlide(Math.max(0, activeSlide - 1));
            }}
            aria-label="Scroll carousel left"
          >
            ‹
          </button>
        )}

        {canNext && (
          <button
            type="button"
            className="carousel-nav-btn next"
            onClick={(e) => {
              e.stopPropagation();
              scrollToSlide(Math.min(media.length - 1, activeSlide + 1));
            }}
            aria-label="Scroll carousel right"
          >
            ›
          </button>
        )}

        <div
          className="carousel-footer"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="carousel-dots" role="tablist" aria-label="Media slides">
            {media.map((m, idx) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={idx === activeSlide}
                aria-label={`Go to media ${idx + 1}`}
                className={`carousel-dot${idx === activeSlide ? " active" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  scrollToSlide(idx);
                }}
              />
            ))}
          </div>
          <span className="carousel-counter">
            {activeSlide + 1} / {media.length}
          </span>
        </div>
      </div>

      {viewerIndex !== null && (
        <MediaViewer
          media={media}
          index={viewerIndex}
          onChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      )}
    </>
  );
}
