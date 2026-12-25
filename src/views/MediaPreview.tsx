import { useRef } from "react";
import { Media } from "../api";

export const isVideoPath = (path?: string) => /\.(mp4|mov|m4v)$/i.test(path ?? "");

const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

/**
 * Exactly what will be sent (TikTok's Content Sharing Guidelines ask for a
 * preview). For Instagram and TikTok, the frame on screen can be the cover.
 */
export default function MediaPreview({
  media,
  cover,
  onCover,
}: {
  media: Media;
  /** Seconds into the video, or null for the first frame. */
  cover?: number | null;
  /** Leave out when no picked platform uses a cover frame. */
  onCover?: (seconds: number | null) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  if (!isVideoPath(media.path)) return <img className="post-preview" src={media.path} alt="Preview of the image to post" />;
  return (
    <>
      <video ref={video} className="post-preview" src={media.path} controls muted preload="metadata" />
      {onCover && (
        <div className="row cover-pick">
          <button
            type="button"
            onClick={() => {
              video.current?.pause();
              onCover(Math.round((video.current?.currentTime ?? 0) * 10) / 10);
            }}
          >
            Use this frame as the cover
          </button>
          <span className="muted">{cover == null ? "Cover: first frame" : `Cover: ${clock(cover)}`}</span>
          {cover != null && (
            <>
              <button type="button" className="link" onClick={() => video.current && (video.current.currentTime = cover)}>
                Show it
              </button>
              <button type="button" className="link" onClick={() => onCover(null)}>
                Clear
              </button>
            </>
          )}
        </div>
      )}
      {onCover && <p className="note">Play or drag to the moment you want, then press the button. For Instagram and TikTok.</p>}
    </>
  );
}
