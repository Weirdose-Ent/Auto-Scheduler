import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, Group, Media, platformName, Post } from "../api";
import { toLocalInput } from "../lib/dates";
import { play } from "../lib/sounds";
import { Select } from "./Menu";
import MediaPreview, { isVideoPath } from "./MediaPreview";

/** Postiz hands captions back as HTML; the box shows plain text. */
export function captionText(html: string) {
  const lines = html.replace(/<\/p>\s*(?=<p)/gi, "\n").replace(/<br\s*\/?>/gi, "\n");
  return (new DOMParser().parseFromString(lines, "text/html").body.textContent ?? "").trim();
}

function storedTitle(settings: Post["settings"]) {
  try {
    const s = typeof settings === "string" ? JSON.parse(settings) : settings;
    return typeof s?.title === "string" ? (s.title as string) : "";
  } catch {
    return "";
  }
}

/** Change a post that hasn't gone out yet, or fix one that failed and send it again. */
export default function EditPostForm({ group, post, onClose, onSaved }: { group: Group; post: Post; onClose: () => void; onSaved: () => void }) {
  const platform = post.integration.providerIdentifier ?? "";
  const failed = post.state === "ERROR";
  const [content, setContent] = useState(() => (/<\w+[^>]*>/.test(post.content) ? captionText(post.content) : post.content));
  const [title, setTitle] = useState(() => storedTitle(post.settings));
  const [when, setWhen] = useState(() => {
    const at = new Date(post.publishDate);
    const soon = new Date(Date.now() + 15 * 60 * 1000);
    return toLocalInput(failed && at < soon ? soon : at);
  });
  const [mode, setMode] = useState<"schedule" | "draft">(post.state === "DRAFT" ? "draft" : "schedule");
  // undefined while looking it up, null when this computer doesn't know what was attached
  const [media, setMedia] = useState<Media[] | null | undefined>(undefined);
  const [noVideo, setNoVideo] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.postMedia(group.id, post.id).then(setMedia).catch(() => setMedia(null));
  }, [group.id, post.id]);

  const usesCover = platform.startsWith("instagram") || platform === "tiktok";
  const cover = media?.[0]?.thumbnailTimestamp;

  async function pick() {
    const path = await open({ multiple: false, filters: [{ name: "Video or image", extensions: ["mp4", "mov", "m4v", "jpg", "jpeg", "png"] }] });
    if (!path || Array.isArray(path)) return;
    setBusy("Uploading…");
    setError(null);
    try {
      setMedia([await api.uploadMedia(group.id, path)]);
      play("drop");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy("Saving…");
    setError(null);
    try {
      await api.editPost(group.id, post.id, { content, mode, date: new Date(when).toISOString(), media: media ?? [], title: platform === "youtube" ? title : undefined });
      play("confirm");
      onSaved();
    } catch (e) {
      play("error");
      setError(String(e));
      setBusy(null);
    }
  }

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>{failed ? "Fix and send again" : "Edit post"}</h2>
        <span className="from-item">
          {platformName(platform)} · <strong>{post.integration.name}</strong>
        </span>
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>
      {failed && post.error && <div className="banner error">{post.error}</div>}

      <div className="field">
        <span>Video</span>
        {media === null && (
          <div className="banner warn">
            This post was made on another computer or an older version, so its video can't be shown here. Choose the file again to keep it on the post.
          </div>
        )}
        <div className="row">
          <button onClick={pick} disabled={!!busy || media === undefined}>
            {media?.length ? "Replace file" : "Choose file"}
          </button>
          {media?.[0] && <span className="muted ellipsis">{media[0].path.split("/").pop()}</span>}
        </div>
        {media === null && (
          <label className="check">
            <input type="checkbox" checked={noVideo} onChange={(e) => setNoVideo(e.target.checked)} />
            It has no video, just the caption
          </label>
        )}
        {media?.[0] && (
          <MediaPreview
            media={media[0]}
            cover={cover == null ? null : cover / 1000}
            onCover={
              usesCover && isVideoPath(media[0].path)
                ? (s) => setMedia([{ ...media[0], thumbnailTimestamp: s == null ? undefined : Math.round(s * 1000) }, ...media.slice(1)])
                : undefined
            }
          />
        )}
      </div>

      {platform === "youtube" && (
        <label className="field">
          <span>Title</span>
          <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
        </label>
      )}
      <label className="field">
        <span>Caption</span>
        <textarea rows={5} value={content} onChange={(e) => setContent(e.target.value)} />
      </label>
      <div className="row">
        <label className="field">
          <span>When</span>
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        </label>
        <label className="field">
          <span>Save as</span>
          <Select
            value={mode}
            onChange={(v) => setMode(v as "schedule" | "draft")}
            options={[
              { value: "schedule", label: "Scheduled post" },
              { value: "draft", label: "Draft" },
            ]}
          />
        </label>
      </div>
      <p className="note">This changes the {platformName(platform)} post only. Its other settings stay as they were.</p>
      {error && <div className="banner error">{error}</div>}
      <div className="row end">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={!!busy || !when || media === undefined || (media === null && !noVideo)}>
          {busy ?? (mode === "draft" ? "Save draft" : failed ? "Send at this time" : "Save changes")}
        </button>
      </div>
    </div>
  );
}
