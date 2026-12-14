import { useEffect, useState } from "react";
import { defaultProject, setTeam, useProjectFilter, useTeam } from "../lib/team";
import { ProjectSelect } from "./TeamBits";
import { open } from "@tauri-apps/plugin-dialog";
import { play } from "../lib/sounds";
import { api, Account, Group, Media, PlatformOptions, platformName, PostDraft } from "../api";

function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function NewPostForm({
  group,
  onClose,
  onCreated,
  initialFile,
  draft,
}: {
  group: Group;
  onClose: () => void;
  onCreated: () => void;
  /** A finished short to attach straight away (from Make shorts). */
  initialFile?: string;
  /** Filled in from a To-Do or Timeline item ("Schedule this"). */
  draft?: PostDraft;
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [content, setContent] = useState(draft?.caption ?? "");
  const [title, setTitle] = useState("");
  const [when, setWhen] = useState(() => {
    const soon = new Date(Date.now() + 60 * 60 * 1000);
    // The item's day at the picked time (midday if none), unless that has already passed.
    const noon = draft?.date ? new Date(`${draft.date}T${draft.time ?? "12:00"}:00`) : null;
    return toLocalInput(noon && noon > soon ? noon : soon);
  });
  const [mode, setMode] = useState<"schedule" | "draft">("schedule");
  const team = useTeam(group.id);
  const [filter] = useProjectFilter(group.id);
  const [project, setProject] = useState<string | null>(draft ? draft.project ?? null : defaultProject(filter));
  const [media, setMedia] = useState<Media[]>([]);
  const [opts, setOpts] = useState<PlatformOptions>({ youtubePrivacy: "public", tiktokPrivacy: "PUBLIC_TO_EVERYONE", tiktokAllowComments: true, instagramPostType: "post" });
  const [tagsText, setTagsText] = useState("");
  const [collabText, setCollabText] = useState("");
  const set = (patch: Partial<PlatformOptions>) => setOpts((o) => ({ ...o, ...patch }));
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
  const hasInstagram = picked.some((a) => a.identifier.startsWith("instagram"));
  const isVideo = /\.(mp4|mov|m4v)$/i.test(media[0]?.path ?? "");
  const splitList = (t: string) => t.split(",").map((x) => x.trim()).filter(Boolean);

  async function pickThumbnail() {
    const path = await open({ multiple: false, filters: [{ name: "Image", extensions: ["jpg", "jpeg", "png"] }] });
    if (!path || Array.isArray(path)) return;
    setBusy("Uploading…");
    setError(null);
    try {
      set({ youtubeThumbnail: await api.uploadMedia(group.id, path) });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    if (initialFile) attach(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  async function attach(path: string) {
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

  async function pickVideo() {
    const path = await open({
      multiple: false,
      filters: [{ name: "Video or image", extensions: ["mp4", "mov", "m4v", "jpg", "jpeg", "png"] }],
    });
    if (!path || Array.isArray(path)) return;
    await attach(path);
  }

  async function submit() {
    setBusy("Saving…");
    setError(null);
    try {
      const created = await api.createPost(group.id, {
        integrationIds: selected,
        content,
        mode,
        date: new Date(when).toISOString(),
        media,
        title: title || undefined,
        options: {
          ...opts,
          youtubeTags: splitList(tagsText),
          instagramCollaborators: splitList(collabText),
          coverSeconds: isVideo ? opts.coverSeconds ?? null : null,
          instagramTrial: isVideo && opts.instagramPostType !== "story" && !!opts.instagramTrial,
        },
      });
      if (project && created?.length) {
        await api
          .setPostProject(group.id, created.map((c) => c.postId), project)
          .then((t) => setTeam(group.id, t))
          .catch(() => {});
      }
      if (draft?.source && created?.[0]) {
        await api.linkPost(group.id, draft.source.kind, draft.source.id, created[0].postId, new Date(when).toISOString()).catch(() => {});
      }
      play("confirm");
      onCreated();
    } catch (e) {
      play("error");
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>New post</h2>
        {draft?.source && (
          <span className="from-item">
            From {draft.source.kind === "todo" ? "To-Do" : "Timeline"}: <strong>{draft.source.title}</strong>
          </span>
        )}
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

      {isVideo && (hasInstagram || hasTikTok) && (
        <label className="field narrow">
          <span>Cover frame (seconds into the video, Instagram and TikTok)</span>
          <input
            type="number"
            min={0}
            step={0.1}
            value={opts.coverSeconds ?? ""}
            onChange={(e) => set({ coverSeconds: e.target.value === "" ? null : Number(e.target.value) })}
            placeholder="First frame"
          />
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
        {(team?.projects.length ?? 0) > 0 && (
          <label className="field">
            <span>Project</span>
            <ProjectSelect team={team} value={project} onChange={setProject} />
          </label>
        )}
      </div>

      {needsTitle && (
        <fieldset className="platform">
          <legend>YouTube</legend>
          <label className="field">
            <span>Title</span>
            <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Defaults to the first line of the caption" />
          </label>
          <div className="row">
            <label className="field">
              <span>Visibility</span>
              <select value={opts.youtubePrivacy} onChange={(e) => set({ youtubePrivacy: e.target.value as PlatformOptions["youtubePrivacy"] })}>
                <option value="public">Public</option>
                <option value="unlisted">Unlisted</option>
                <option value="private">Private</option>
              </select>
            </label>
            <label className="field">
              <span>Tags (comma separated)</span>
              <input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="shorts, music" />
            </label>
          </div>
          <div className="row">
            <label className="check">
              <input type="checkbox" checked={!!opts.youtubeMadeForKids} onChange={(e) => set({ youtubeMadeForKids: e.target.checked })} />
              Made for kids
            </label>
            <button onClick={pickThumbnail} disabled={!!busy}>
              {opts.youtubeThumbnail ? "Replace thumbnail" : "Add thumbnail image"}
            </button>
            {opts.youtubeThumbnail && <span className="muted ellipsis">{opts.youtubeThumbnail.path.split("/").pop()}</span>}
          </div>
        </fieldset>
      )}

      {hasTikTok && (
        <fieldset className="platform">
          <legend>TikTok</legend>
          <label className="field">
            <span>Who can view</span>
            <select value={opts.tiktokPrivacy} onChange={(e) => set({ tiktokPrivacy: e.target.value as PlatformOptions["tiktokPrivacy"] })}>
              <option value="PUBLIC_TO_EVERYONE">Everyone</option>
              <option value="FOLLOWER_OF_CREATOR">Followers</option>
              <option value="MUTUAL_FOLLOW_FRIENDS">Friends</option>
              <option value="SELF_ONLY">Only me</option>
            </select>
          </label>
          <div className="row">
            <label className="check">
              <input type="checkbox" checked={opts.tiktokAllowComments ?? true} onChange={(e) => set({ tiktokAllowComments: e.target.checked })} />
              Comments
            </label>
            <label className="check">
              <input type="checkbox" checked={!!opts.tiktokAllowDuet} onChange={(e) => set({ tiktokAllowDuet: e.target.checked })} />
              Duet
            </label>
            <label className="check">
              <input type="checkbox" checked={!!opts.tiktokAllowStitch} onChange={(e) => set({ tiktokAllowStitch: e.target.checked })} />
              Stitch
            </label>
          </div>
          <p className="note">TikTok posts go to the account's TikTok inbox as a draft. The owner finishes and posts them within 24 hours.</p>
        </fieldset>
      )}

      {hasInstagram && (
        <fieldset className="platform">
          <legend>Instagram</legend>
          <div className="row">
            <label className="field">
              <span>Post as</span>
              <select value={opts.instagramPostType} onChange={(e) => set({ instagramPostType: e.target.value as "post" | "story" })}>
                <option value="post">Reel / post</option>
                <option value="story">Story</option>
              </select>
            </label>
            <label className="field">
              <span>Collaborators (usernames, comma separated)</span>
              <input value={collabText} onChange={(e) => setCollabText(e.target.value)} placeholder="@someone" />
            </label>
          </div>
          {isVideo && opts.instagramPostType !== "story" && (
            <div className="trial">
              <label className="check">
                <input type="checkbox" checked={!!opts.instagramTrial} onChange={(e) => set({ instagramTrial: e.target.checked })} />
                Post as a trial reel
              </label>
              <p className="note">Shown to people who don't follow you first, so you can test it without it landing on your followers' feeds.</p>
              {opts.instagramTrial && (
                <div className="segmented" role="radiogroup" aria-label="After the trial">
                  {(
                    [
                      ["SS_PERFORMANCE", "Share with followers if it does well"],
                      ["MANUAL", "I'll decide in Instagram"],
                    ] as const
                  ).map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={(opts.instagramGraduation ?? "SS_PERFORMANCE") === v}
                      className={(opts.instagramGraduation ?? "SS_PERFORMANCE") === v ? "on" : ""}
                      onClick={() => set({ instagramGraduation: v })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </fieldset>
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
