import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, Account, Group, Media, platformName } from "../api";

function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function NewPostForm({
  group,
  onClose,
  onCreated,
}: {
  group: Group;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [content, setContent] = useState("");
  const [title, setTitle] = useState("");
  const [when, setWhen] = useState(() => toLocalInput(new Date(Date.now() + 60 * 60 * 1000)));
  const [mode, setMode] = useState<"schedule" | "draft">("schedule");
  const [media, setMedia] = useState<Media[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .listAccounts(group.id)
      .then((r) => {
        setAccounts(r.data.filter((a) => !a.disabled));
        if (r.offline) setError("Postiz is offline, so posts can't be created right now.");
      })
      .catch((e) => setError(String(e)));
  }, [group.id]);

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const picked = accounts.filter((a) => selected.includes(a.id));
  const needsTitle = picked.some((a) => a.identifier === "youtube");
  const hasTikTok = picked.some((a) => a.identifier === "tiktok");

  async function pickVideo() {
    const path = await open({
      multiple: false,
      filters: [{ name: "Video or image", extensions: ["mp4", "mov", "m4v", "jpg", "jpeg", "png"] }],
    });
    if (!path || Array.isArray(path)) return;
    setBusy("Uploading…");
    setError(null);
    try {
      const m = await api.uploadMedia(group.id, path);
      setMedia([m]);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function submit() {
    setBusy("Saving…");
    setError(null);
    try {
      await api.createPost(group.id, {
        integrationIds: selected,
        content,
        mode,
        date: new Date(when).toISOString(),
        media,
        title: title || undefined,
      });
      onCreated();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>New post</h2>
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="field">
        <span>Accounts</span>
        <div className="accounts">
          {accounts.length === 0 && <span className="muted">No accounts connected to this group in Postiz.</span>}
          {accounts.map((a) => (
            <label key={a.id} className={selected.includes(a.id) ? "acct-pill on" : "acct-pill"}>
              <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(a.id)} />
              {platformName(a.identifier)} · {a.name}
            </label>
          ))}
        </div>
      </div>

      <div className="field">
        <span>Video</span>
        <div className="row">
          <button onClick={pickVideo} disabled={!!busy}>
            {media.length ? "Replace file" : "Choose file"}
          </button>
          {media[0] && <span className="muted ellipsis">{media[0].path.split("/").pop()}</span>}
        </div>
      </div>

      {needsTitle && (
        <label className="field">
          <span>YouTube title</span>
          <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Defaults to the first line of the caption" />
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
          <select value={mode} onChange={(e) => setMode(e.target.value as "schedule" | "draft")}>
            <option value="schedule">Scheduled post</option>
            <option value="draft">Draft</option>
          </select>
        </label>
      </div>

      {hasTikTok && (
        <p className="note">TikTok posts go to the account's TikTok inbox as a draft. The owner finishes and posts them within 24 hours.</p>
      )}
      {error && <div className="banner error">{error}</div>}

      <div className="row end">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={submit} disabled={!!busy || selected.length === 0}>
          {busy ?? (mode === "draft" ? "Save draft" : "Schedule")}
        </button>
      </div>
    </div>
  );
}
