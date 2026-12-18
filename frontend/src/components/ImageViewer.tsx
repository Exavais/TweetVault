import { useCallback, useEffect, useRef, useState } from "react";
import type { Media } from "../types/tweet";
import { getStorageUrl } from "../utils/media";

interface ImageViewerProps {
  media: Media;
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export default function ImageViewer({ media }: ImageViewerProps) {
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });

  const resetView = useCallback(() => {
    setScale(1);
    setPosition({ x: 0, y: 0 });
    dragRef.current.active = false;
    dragRef.current.pointerId = null;
    setIsDragging(false);
  }, []);

  // Attach non-passive wheel listener for smooth zoom without page scroll
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    function handleWheel(e: WheelEvent) {
      e.preventDefault();
      e.stopPropagation();
      const factor = Math.exp(-e.deltaY * 0.0018);
      setScale((prev) => {
        const next = clamp(Number((prev * factor).toFixed(3)), MIN_SCALE, MAX_SCALE);
        if (next <= MIN_SCALE) {
          setPosition({ x: 0, y: 0 });
        }
        return next;
      });
    }

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleWheel);
    };
  }, []);

  function handlePointerDown(e: React.PointerEvent<HTMLImageElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: position.x,
      originY: position.y,
    };
    setIsDragging(true);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLImageElement>) {
    if (!dragRef.current.active || dragRef.current.pointerId !== e.pointerId) {
      return;
    }
    e.preventDefault();
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setPosition({
      x: dragRef.current.originX + dx,
      y: dragRef.current.originY + dy,
    });
  }

  function stopDragging(e: React.PointerEvent<HTMLImageElement>) {
    if (!dragRef.current.active) return;
    if (
      dragRef.current.pointerId !== null &&
      e.currentTarget.hasPointerCapture(dragRef.current.pointerId)
    ) {
      e.currentTarget.releasePointerCapture(dragRef.current.pointerId);
    }
    dragRef.current.active = false;
    dragRef.current.pointerId = null;
    setIsDragging(false);
  }

  function handleDoubleClick(e: React.MouseEvent) {
    e.stopPropagation();
    if (scale > 1.05) {
      resetView();
    } else {
      setScale(2.2);
      setPosition({ x: 0, y: 0 });
    }
  }

  function adjustZoom(delta: number) {
    setScale((prev) => {
      const next = clamp(Number((prev + delta).toFixed(2)), MIN_SCALE, MAX_SCALE);
      if (next <= MIN_SCALE) {
        setPosition({ x: 0, y: 0 });
      }
      return next;
    });
  }

  const src = getStorageUrl(media.file_path);

  return (
    <div
      ref={stageRef}
      className="viewer-image-wrap"
      onClick={(e) => {
        // Clicking empty space outside the image bubbles to backdrop close
        if (e.target !== stageRef.current) {
          e.stopPropagation();
        }
      }}
    >
      {src ? (
        <img
          className="viewer-image"
          src={src}
          alt={media.filename}
          draggable={false}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={handleDoubleClick}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={stopDragging}
          onPointerCancel={stopDragging}
          onLostPointerCapture={stopDragging}
          style={{
            cursor: isDragging ? "grabbing" : "grab",
            transform: `translate3d(${position.x}px, ${position.y}px, 0) scale(${scale})`,
            transition: isDragging ? "none" : "transform 0.08s ease-out",
          }}
        />
      ) : (
        <div style={{ color: "#fff" }}>Image unavailable</div>
      )}

      {/* Floating zoom toolbar */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "absolute",
          bottom: 20,
          left: "50%",
          transform: "translateX(-50%)",
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "6px 10px",
          borderRadius: 999,
          background: "rgba(15, 20, 25, 0.78)",
          border: "1px solid rgba(255, 255, 255, 0.16)",
          backdropFilter: "blur(8px)",
          zIndex: 12,
        }}
      >
        <button
          type="button"
          className="viewer-icon-btn"
          style={{ width: 30, height: 30, minWidth: 30 }}
          onClick={() => adjustZoom(-0.5)}
          aria-label="Zoom out"
        >
          −
        </button>
        <span
          style={{
            fontSize: 13,
            fontWeight: 600,
            minWidth: 46,
            textAlign: "center",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          className="viewer-icon-btn"
          style={{ width: 30, height: 30, minWidth: 30 }}
          onClick={() => adjustZoom(0.5)}
          aria-label="Zoom in"
        >
          +
        </button>
        {(scale !== 1 || position.x !== 0 || position.y !== 0) && (
          <button
            type="button"
            className="viewer-icon-btn"
            style={{ height: 30, fontSize: 12 }}
            onClick={resetView}
          >
            Reset
          </button>
        )}
      </div>
    </div>
  );
}
