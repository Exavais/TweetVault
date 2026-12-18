import { useState } from "react";
import type { User } from "../types/tweet";
import { getStorageUrl } from "../utils/media";

interface AvatarProps {
  user: User;
  size?: number;
}

const PALETTE = [
  "#1d9bf0",
  "#7c3aed",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#6366f1",
];

function getInitials(user: User): string {
  const source = (user.display_name || user.username || "?").trim();
  return source.slice(0, 1).toUpperCase();
}

function getColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length];
}

export default function Avatar({ user, size = 46 }: AvatarProps) {
  const [failed, setFailed] = useState(false);
  const src = getStorageUrl(user.avatar_path);

  if (src && !failed) {
    return (
      <img
        className="avatar-img"
        src={src}
        alt={`${user.display_name || user.username} avatar`}
        width={size}
        height={size}
        style={{ width: size, height: size }}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <div
      className="avatar-fallback"
      aria-label={`${user.display_name || user.username} avatar`}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.42),
        background: getColor(user.twitter_id || user.username),
      }}
    >
      {getInitials(user)}
    </div>
  );
}
