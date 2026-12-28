import { Select } from "./Menu";
import { useEffect, useState } from "react";
import { defaultProject, setTeam, useProjectFilter, useTeam } from "../lib/team";
import { ProjectSelect } from "./TeamBits";
import { open } from "@tauri-apps/plugin-dialog";
import { play } from "../lib/sounds";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Account, Group, Media, PlatformOptions, platformName, PostDraft, TrialAccess } from "../api";
import { LINKS, TIKTOK_DIRECT_POST } from "../lib/platformLinks";
import { toLocalInput } from "../lib/dates";
import { clearForm, savedForm, saveForm } from "../lib/newPost";
import { useKept } from "../lib/kept";
import MediaPreview, { isVideoPath } from "./MediaPreview";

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
  // Carry on with a half-written post, unless this one was opened for something new.
  const [saved] = useState(() => (draft || initialFile ? null : savedForm(group.id)));
  const [selected, setSelected] = useState<string[]>(saved?.selected ?? []);
  const [content, setContent] = useState(saved?.content ?? draft?.caption ?? "");
  const [perPlatform, setPerPlatform] = useState(saved?.perPlatform ?? false);
  const [captions, setCaptions] = useState<Record<string, string>>(saved?.captions ?? {});
  const [title, setTitle] = useState(saved?.title ?? "");
  const source = saved?.source ?? draft?.source;
  const [when, setWhen] = useState(() => {
    const soon = new Date(Date.now() + 60 * 60 * 1000);
    if (saved && new Date(saved.when) > new Date()) return saved.when;
    // The item's day at the picked time (midday if none), unless that has already passed.
    const noon = draft?.date ? new Date(`${draft.date}T${draft.time ?? "12:00"}:00`) : null;
    return toLocalInput(noon && noon > soon ? noon : soon);
  });
  const [mode, setMode] = useState<"schedule" | "draft">(saved?.mode ?? "schedule");
  const team = useTeam(group.id);
  const [filter] = useProjectFilter(group.id);
  const [project, setProject] = useState<string | null>(saved ? saved.project : draft ? draft.project ?? null : defaultProject(filter));
  const [media, setMedia] = useState<Media[]>(saved?.media ?? []);
  const [opts, setOpts] = useState<PlatformOptions>(saved?.opts ?? { youtubePrivacy: "public", instagramPostType: "post" });
  const [tagsText, setTagsText] = useState(saved?.tagsText ?? "");
  const [collabText, setCollabText] = useState(saved?.collabText ?? "");
  const set = (patch: Partial<PlatformOptions>) => setOpts((o) => ({ ...o, ...patch }));
  // Kept as it's typed, so switching screens or an update never loses it.
  useEffect(() => {
    saveForm(group.id, { selected, content, captions, perPlatform, title, when, mode, project, media, opts, tagsText, collabText, source });
  }, [group.id, selected, content, captions, perPlatform, title, when, mode, project, media, opts, tagsText, collabText, source]);
  const discard = () => {
    clearForm(group.id);
    onClose();
  };
  const [trialAccess, setTrialAccess] = useKept<TrialAccess[]>(`${group.id}:trial-access`);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .listAccounts(group.id)
      .then((r) => {
        setAccounts(r.data.filter((a) => !a.disabled));
        if (r.offline) setError("Postiz is offline, so posts can't be created right now.");
      })
      .catch((e) => setError(String(e)))
      // After the accounts, so one that was just added is checked too.
      .then(() => api.trialReelAccess(group.id))
      .then(setTrialAccess)
      .catch(() => {});
  }, [group.id, setTrialAccess]);

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const picked = accounts.filter((a) => selected.includes(a.id));
  const needsTitle = picked.some((a) => a.identifier === "youtube");
  const hasTikTok = picked.some((a) => a.identifier === "tiktok");
  const youtubeNames = picked.filter((a) => a.identifier === "youtube").map((a) => a.name);
  const tiktokNames = picked.filter((a) => a.identifier === "tiktok").map((a) => a.name);
  const tiktokDirect = TIKTOK_DIRECT_POST && hasTikTok && !!opts.tiktokDirectPost;
  // TikTok's Content Sharing Guidelines: who can view has no default, and a
  // commercial disclosure must say what it promotes.
  const tiktokProblem = !tiktokDirect
    ? null
    : !opts.tiktokPrivacy
      ? "Choose who can view the TikTok post."
      : opts.tiktokCommercial && !opts.tiktokYourBrand && !opts.tiktokBrandedContent
        ? "You need to indicate if your content promotes yourself, a third party, or both."
        : null;
  const brandedOn = tiktokDirect && !!opts.tiktokCommercial && !!opts.tiktokBrandedContent;
  const tiktokLabel = !opts.tiktokCommercial
    ? null
    : opts.tiktokBrandedContent
      ? "Your video will be labeled as 'Paid partnership'"
      : opts.tiktokYourBrand
        ? "Your video will be labeled as 'Promotional content'"
        : null;
  const link = (url: string, label: string) => (
    <button type="button" className="link" title={url} onClick={() => openUrl(url)}>
      {label}
    </button>
  );
  const hasInstagram = picked.some((a) => a.identifier.startsWith("instagram"));
  // Instagram refuses trial reels from accounts under 200 followers.
  const pickedInstagram = picked.filter((a) => a.identifier.startsWith("instagram"));
  const trialFor = (a: Account) => trialAccess?.find((t) => t.accountId === a.id);
  const tooSmall = pickedInstagram.filter((a) => trialFor(a)?.allowed === false);
  const unsure = trialAccess ? pickedInstagram.filter((a) => trialFor(a)?.allowed == null) : [];
  const trialAllowed = pickedInstagram.length > 0 && pickedInstagram.every((a) => trialFor(a)?.allowed);
  const confirmTrial = (a: Account) =>
    api
      .confirmTrialReels(group.id, a.id)
      .then((t) => setTrialAccess([...(trialAccess ?? []).filter((x) => x.accountId !== a.id), t]))
      .catch((e) => setError(String(e)));
  const isVideo = isVideoPath(media[0]?.path);
  const pickedPlatforms = [...new Set(picked.map((a) => a.identifier))];
  const splitCaptions = perPlatform && pickedPlatforms.length > 1;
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
      const m = await api.uploadMedia(group.id, path);
      // Someone may have gone to another screen meanwhile: keep the video for when they're back.
      const kept = savedForm(group.id);
      if (kept) saveForm(group.id, { ...kept, media: [m], opts: { ...kept.opts, coverSeconds: null } });
      setMedia([m]);
      set({ coverSeconds: null });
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
        captions: splitCaptions ? Object.fromEntries(pickedPlatforms.map((p) => [p, captions[p] ?? content])) : undefined,
        mode,
        date: new Date(when).toISOString(),
        media,
        title: title || undefined,
        options: {
          ...opts,
          youtubeTags: splitList(tagsText),
          tiktokDirectPost: tiktokDirect,
          instagramCollaborators: splitList(collabText),
          coverSeconds: isVideo ? opts.coverSeconds ?? null : null,
          instagramTrial: isVideo && opts.instagramPostType !== "story" && trialAllowed && !!opts.instagramTrial,
        },
      });
      if (project && created?.length) {
        await api
          .setPostProject(group.id, created.map((c) => c.postId), project)
          .then((t) => setTeam(group.id, t))
          .catch(() => {});
      }
      if (source && created?.[0]) {
        await api.linkPost(group.id, source.kind, source.id, created[0].postId, new Date(when).toISOString()).catch(() => {});
      }
      play("confirm");
      clearForm(group.id);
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
        {source && (
          <span className="from-item">
            From {source.kind === "todo" ? "To-Do" : "Timeline"}: <strong>{source.title}</strong>
          </span>
        )}
        <button className="link" onClick={discard}>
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
        {media[0] && (
          <MediaPreview media={media[0]} cover={opts.coverSeconds} onCover={isVideo && (hasInstagram || hasTikTok) ? (s) => set({ coverSeconds: s }) : undefined} />
        )}
      </div>

      {!splitCaptions && (
        <label className="field">
          <span>Caption</span>
          <textarea rows={5} value={content} onChange={(e) => setContent(e.target.value)} />
        </label>
      )}
      {pickedPlatforms.length > 1 && (
        <label className="check">
          <input type="checkbox" checked={perPlatform} onChange={(e) => setPerPlatform(e.target.checked)} />
          Different caption for each platform
        </label>
      )}
      {splitCaptions &&
        pickedPlatforms.map((p) => (
          <label key={p} className="field">
            <span>{platformName(p)} caption</span>
            <textarea rows={3} value={captions[p] ?? content} onChange={(e) => setCaptions((c) => ({ ...c, [p]: e.target.value }))} />
          </label>
        ))}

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
          <p className="note">
            Uploads to <strong>{youtubeNames.join(", ")}</strong>
          </p>
          <label className="field">
            <span>Title</span>
            <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Defaults to the first line of the caption" />
          </label>
          <div className="row">
            <label className="field">
              <span>Visibility</span>
              <Select
                value={opts.youtubePrivacy ?? ""}
                onChange={(v) => set({ youtubePrivacy: v as PlatformOptions["youtubePrivacy"] })}
                options={[
                  { value: "public", label: "Public" },
                  { value: "unlisted", label: "Unlisted" },
                  { value: "private", label: "Private" },
                ]}
              />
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
          <p className="note">
            Posting as <strong>{tiktokNames.join(", ")}</strong>
          </p>
          {TIKTOK_DIRECT_POST && <div className="segmented" role="radiogroup" aria-label="How it goes to TikTok">
            {(
              [
                [false, "Send to TikTok inbox as a draft"],
                [true, "Post directly"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={!!opts.tiktokDirectPost === v}
                className={!!opts.tiktokDirectPost === v ? "on" : ""}
                onClick={() => set({ tiktokDirectPost: v })}
              >
                {label}
              </button>
            ))}
          </div>}

          {!tiktokDirect && (
            <p className="note">
              The video lands in the account's TikTok inbox. The owner opens the TikTok notification to add the caption, choose who can view it
              and post it, within 24 hours. TikTok allows at most 5 waiting drafts per account each day.
            </p>
          )}

          {tiktokDirect && (
            <>
              <label className="field">
                <span>Who can view this video</span>
                <Select
                  value={opts.tiktokPrivacy ?? ""}
                  placeholder="Choose…"
                  onChange={(v) => set({ tiktokPrivacy: v as PlatformOptions["tiktokPrivacy"] })}
                  options={[
                    { value: "PUBLIC_TO_EVERYONE", label: "Everyone" },
                    { value: "FOLLOWER_OF_CREATOR", label: "Followers" },
                    { value: "MUTUAL_FOLLOW_FRIENDS", label: "Friends" },
                    { value: "SELF_ONLY", label: "Only me", disabled: brandedOn, title: brandedOn ? "Branded content visibility cannot be set to private." : undefined },
                  ]}
                />
              </label>
              <div className="row">
                <label className="check">
                  <input type="checkbox" checked={!!opts.tiktokAllowComments} onChange={(e) => set({ tiktokAllowComments: e.target.checked })} />
                  Allow comments
                </label>
                <label className="check">
                  <input type="checkbox" checked={!!opts.tiktokAllowDuet} onChange={(e) => set({ tiktokAllowDuet: e.target.checked })} />
                  Allow Duet
                </label>
                <label className="check">
                  <input type="checkbox" checked={!!opts.tiktokAllowStitch} onChange={(e) => set({ tiktokAllowStitch: e.target.checked })} />
                  Allow Stitch
                </label>
              </div>

              <div className="disclosure">
                <label className="check" title="You need to indicate if your content promotes yourself, a third party, or both.">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={!!opts.tiktokCommercial}
                    onChange={(e) => set({ tiktokCommercial: e.target.checked, ...(e.target.checked ? {} : { tiktokYourBrand: false, tiktokBrandedContent: false }) })}
                  />
                  Disclose commercial content
                </label>
                {opts.tiktokCommercial && (
                  <div className="check-indent">
                    <label className="check">
                      <input type="checkbox" checked={!!opts.tiktokYourBrand} onChange={(e) => set({ tiktokYourBrand: e.target.checked })} />
                      Your brand <span className="muted">(you're promoting yourself or your own business)</span>
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={!!opts.tiktokBrandedContent}
                        onChange={(e) => {
                          const on = e.target.checked;
                          // Branded content can't be private: move "Only me" to Everyone and say so.
                          if (on && opts.tiktokPrivacy === "SELF_ONLY") {
                            set({ tiktokBrandedContent: true, tiktokPrivacy: "PUBLIC_TO_EVERYONE" });
                            setError("Branded content can't be private, so who can view was changed to Everyone.");
                          } else set({ tiktokBrandedContent: on });
                        }}
                      />
                      Branded content <span className="muted">(you're promoting another brand or a third party)</span>
                    </label>
                    {tiktokLabel ? (
                      <p className="note">{tiktokLabel}</p>
                    ) : (
                      <p className="note">You need to indicate if your content promotes yourself, a third party, or both.</p>
                    )}
                  </div>
                )}
              </div>
              <p className="note">
                After it's sent, TikTok can take a few minutes to process the video before it appears on the profile. Its status shows on the
                Schedule. Until TikTok approves Daily Dose's audit, direct posts can only be seen by the account owner.
              </p>
            </>
          )}
        </fieldset>
      )}

      {hasInstagram && (
        <fieldset className="platform">
          <legend>Instagram</legend>
          <div className="row">
            <label className="field">
              <span>Post as</span>
              <Select
                value={opts.instagramPostType ?? ""}
                onChange={(v) => set({ instagramPostType: v as "post" | "story" })}
                options={[
                  { value: "post", label: "Reel / post" },
                  { value: "story", label: "Story" },
                ]}
              />
            </label>
            <label className="field">
              <span>Collaborators (usernames, comma separated)</span>
              <input value={collabText} onChange={(e) => setCollabText(e.target.value)} placeholder="@someone" />
            </label>
          </div>
          {isVideo && opts.instagramPostType !== "story" && (
            <div className="trial">
              <label className={trialAllowed ? "check" : "check off"}>
                <input
                  type="checkbox"
                  disabled={!trialAllowed}
                  checked={trialAllowed && !!opts.instagramTrial}
                  onChange={(e) => set({ instagramTrial: e.target.checked })}
                />
                Post as a trial reel
              </label>
              {tooSmall.length > 0 ? (
                <p className="note">
                  Unavailable to accounts under 200 followers:{" "}
                  {tooSmall.map((a) => `${a.name} has ${trialFor(a)?.followers ?? "fewer"}`).join(", ")}.
                </p>
              ) : unsure.length > 0 ? (
                unsure.map((a) => (
                  <p className="note" key={a.id}>
                    Needs 200 or more followers. Daily Dose can't see how many {a.name} has.{" "}
                    <button type="button" className="link" onClick={() => confirmTrial(a)}>
                      Yes, it has 200 or more
                    </button>
                  </p>
                ))
              ) : (
                <p className="note">Shown to people who don't follow you first, so you can test it without it landing on your followers' feeds.</p>
              )}
              {trialAllowed && opts.instagramTrial && (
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

      {(needsTitle || tiktokDirect) && mode === "schedule" && (
        <p className="note consent-line">
          {needsTitle && <>Daily Dose uploads this to YouTube at the time shown, under the {link(LINKS.youtubeTerms, "YouTube Terms of Service")}. </>}
          {tiktokDirect && (
            <>
              By posting, you agree to TikTok's{" "}
              {brandedOn && (
                <>
                  {link(LINKS.tiktokBrandedContent, "Branded Content Policy")} and{" "}
                </>
              )}
              {link(LINKS.tiktokMusicUsage, "Music Usage Confirmation")}.
            </>
          )}
        </p>
      )}
      {tiktokProblem && <p className="note">{tiktokProblem}</p>}

      <div className="row end">
        <button onClick={discard}>Cancel</button>
        <button className="primary" onClick={submit} disabled={!!busy || selected.length === 0 || !!tiktokProblem}>
          {busy ?? (mode === "draft" ? "Save draft" : "Schedule")}
        </button>
      </div>
    </div>
  );
}
