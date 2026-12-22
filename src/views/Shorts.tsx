import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { api, CaptionStyle, Group, ShortsCheck, ShortsReport, ShortsSettings } from "../api";
import CaptionStyleEditor from "./CaptionStyleEditor";
import { CensorToggle, CensorWordList, censorPrefs } from "./CensorWords";

/** Preview images of the built-in caption styles, made by resolve/make_previews.py:
 * <name>.jpg is the caption over a video frame, <name>.png just the words. */
const PREVIEWS: Record<string, string> = Object.fromEntries(
  Object.entries(import.meta.glob("../assets/captions/*.{jpg,png}", { eager: true, query: "?url", import: "default" })).map(([path, url]) => [
    path.split("/").pop()!,
    url as string,
  ]),
);
const previewFor = (s: CaptionStyle, plain: boolean) => {
  if (s.kind === "group" || s.kind === "custom") return (plain ? s.previewPlain : s.preview) ?? undefined;
  return PREVIEWS[`${s.id.replace(/^presets\//, "")}.${plain ? "png" : "jpg"}`];
};

/** How caption previews are shown: just the words (default) or over a video frame. */
const bgPref = {
  get: () => localStorage.getItem("captionPreviewBg") === "video",
  set: (video: boolean) => localStorage.setItem("captionPreviewBg", video ? "video" : "plain"),
};

const LANGS = [
  ["en", "English"],
  ["auto", "Detect"],
  ["fr", "French"],
  ["de", "German"],
  ["es", "Spanish"],
  ["it", "Italian"],
  ["pt", "Portuguese"],
  ["nl", "Dutch"],
];

const base = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** This computer's shorts setup, checked once at launch and kept while the app runs. */
const cache: { settings?: ShortsSettings; checks: Record<string, ShortsCheck> } = { checks: {} };

/** Called at launch (and when the group changes) so the Make shorts screen opens ready. */
export async function warmShortsCheck(groupId: string) {
  if (!cache.settings) cache.settings = await api.shortsSettings().catch(() => ({}));
  if (!cache.checks[groupId]) cache.checks[groupId] = await api.checkShorts(groupId);
  return cache.checks[groupId];
}

/** Shorts choices that stay the same from run to run (set in Settings → Shorts). */
export const shortsPrefs = {
  asDrafts: () => localStorage.getItem("shortsAsDrafts") !== "0",
  setAsDrafts: (on: boolean) => localStorage.setItem("shortsAsDrafts", on ? "1" : "0"),
  captionStyle: (groupId: string) => localStorage.getItem(`captionStyle:${groupId}`) ?? "",
  setCaptionStyle: (groupId: string, id: string) => localStorage.setItem(`captionStyle:${groupId}`, id),
  stopBeforeRender: () => localStorage.getItem("shortsStopBeforeRender") === "1",
  setStopBeforeRender: (on: boolean) => localStorage.setItem("shortsStopBeforeRender", on ? "1" : "0"),
};

function Status({ ok, children, hint }: { ok: boolean; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="setup-row">
      <span className={ok ? "dot ok" : "dot warn"} aria-hidden />
      <div>
        <div>{children}</div>
        {hint && <small className="muted">{hint}</small>}
      </div>
    </div>
  );
}

/** Settings → Shorts: what this computer needs for Make shorts, and the run-to-run choices. */
export function ShortsSetup({ group }: { group: Group | null }) {
  const [settings, setSettings] = useState<ShortsSettings>(cache.settings ?? {});
  const [check, setCheck] = useState<ShortsCheck | null>(group ? cache.checks[group.id] ?? null : null);
  const [asDrafts, setAsDrafts] = useState(shortsPrefs.asDrafts());
  const [stop, setStop] = useState(shortsPrefs.stopBeforeRender());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!group) return;
    warmShortsCheck(group.id)
      .then((c) => {
        setSettings(cache.settings ?? {});
        setCheck(c);
      })
      .catch((e) => setError(String(e)));
  }, [group]);

  async function pickFolder(key: keyof ShortsSettings) {
    const dir = await open({ directory: true });
    if (!dir || Array.isArray(dir)) return;
    const saved = await api.saveShortsSettings({ ...settings, [key]: dir });
    cache.settings = saved;
    setSettings(saved);
    if (!group) return;
    try {
      const c = await api.checkShorts(group.id);
      cache.checks[group.id] = c;
      setCheck(c);
    } catch (e) {
      setError(String(e));
    }
  }

  async function useBuiltIn() {
    const saved = await api.saveShortsSettings({ ...settings, scriptDir: null });
    cache.settings = saved;
    setSettings(saved);
    if (group) {
      const c = await api.checkShorts(group.id);
      cache.checks[group.id] = c;
      setCheck(c);
    }
  }

  return (
    <div className="panel">
      <h2>Shorts</h2>
      <p className="muted">What Make shorts needs on this computer. It's checked once when the app opens.</p>
      {!check ? (
        <p className="muted">Getting ready…</p>
      ) : (
        <div className="setup-list">
          <Status ok={!!check.resolve} hint={!check.resolve && "Not in the usual place. It can still work if it's installed somewhere else."}>
            DaVinci Resolve Studio {check.resolve ? "is installed" : "wasn't found"}
          </Status>
          <Status ok={!!check.python} hint={!check.python && "Resolve needs Python 3 to run the shorts script."}>
            Python {check.python ? "is ready" : "wasn't found"}
          </Status>
          <Status ok={!!check.style} hint={!check.style && `Add a style named after the group (${group?.name ?? "group"}) to change it.`}>
            Captions use {check.style ? <strong>{base(check.style).replace(/\.json$/, "")}</strong> : "the default"} style
          </Status>
          <Status ok={check.scriptFound}>
            {settings.scriptDir ? (
              <>
                Using your own shorts script from <strong title={settings.scriptDir}>{base(settings.scriptDir)}</strong>{" "}
                <button className="link" onClick={useBuiltIn}>
                  Use the built-in one
                </button>
              </>
            ) : (
              "Shorts script comes with the app"
            )}
          </Status>
          <Status ok>
            Finished shorts are saved in{" "}
            {settings.outDir ? <strong title={settings.outDir}>{base(settings.outDir)}</strong> : "the app's own folder"}{" "}
            <button className="link" onClick={() => pickFolder("outDir")}>
              Change…
            </button>
          </Status>
        </div>
      )}
      {check?.problem && <div className="banner warn">{check.problem}</div>}
      {error && <div className="banner error">{error}</div>}

      <h3>Each time you make shorts</h3>
      <label className="check">
        <input
          type="checkbox"
          checked={asDrafts}
          onChange={(e) => {
            shortsPrefs.setAsDrafts(e.target.checked);
            setAsDrafts(e.target.checked);
          }}
        />
        Add finished shorts to the Schedule as drafts
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={stop}
          onChange={(e) => {
            shortsPrefs.setStopBeforeRender(e.target.checked);
            setStop(e.target.checked);
          }}
        />
        Stop before rendering, so I can check the edit in Resolve first
      </label>
      <CensorToggle />
      <CensorWordList />

      <details className="advanced">
        <summary>Advanced</summary>
        <p className="note">
          Resolve's scripting must be set to "Local" (Resolve → Preferences → System → General). Caption styles live in the shorts
          script's <code>styles</code> folder as <code>&lt;group name&gt;.json</code>.
        </p>
        <div className="row">
          <button onClick={() => pickFolder("scriptDir")}>Use my own shorts script…</button>
        </div>
        {check && (
          <div className="kv small">
            <span>Resolve</span>
            <span>{check.resolve ?? "not found"}</span>
            <span>Python</span>
            <span>{check.python ?? "not found"}</span>
            <span>Script</span>
            <span>{settings.scriptDir ?? check.scriptDir ?? "built in"}</span>
            <span>Caption style</span>
            <span>{check.style ?? "default"}</span>
          </div>
        )}
      </details>
    </div>
  );
}

/** Previews drawn on this computer, for looks that use its own fonts. Kept while the app runs. */
const livePreviews: Record<string, Promise<string | null>> = {};

function useLivePreviews(groupId: string, styles: CaptionStyle[], plain: boolean) {
  const [images, setImages] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    (async () => {
      for (const s of styles) {
        if (previewFor(s, plain)) continue;
        const key = `${groupId}:${s.id}:${plain ? "plain" : "video"}`;
        livePreviews[key] ??= api
          .captionStyleJson(groupId, s.id)
          .then((json) => api.previewCaptionStyle(json, plain))
          .then((p) => p.image)
          .catch(() => null);
        const img = await livePreviews[key];
        if (!live) return;
        if (img) setImages((m) => ({ ...m, [key]: img }));
      }
    })();
    return () => {
      live = false;
    };
  }, [groupId, styles, plain]);
  return (s: CaptionStyle) => images[`${groupId}:${s.id}:${plain ? "plain" : "video"}`];
}

const kindLabel = (s: CaptionStyle) =>
  s.kind === "group" ? "group's own" : s.kind === "house" ? "house style" : s.kind === "custom" ? "yours" : null;

/**
 * Every caption look, big, like a font gallery: just the words on a plain
 * card, or (with plain off) over a video frame. The pick is remembered per group.
 */
function CaptionStyleGallery({
  groupId,
  styles,
  value,
  onChange,
  onCustomise,
  plain,
  disabled,
}: {
  groupId: string;
  styles: CaptionStyle[];
  value: string;
  onChange: (id: string) => void;
  onCustomise: (id: string) => void;
  plain: boolean;
  disabled?: boolean;
}) {
  const live = useLivePreviews(groupId, styles, plain);
  const ref = useRef<HTMLDivElement>(null);
  // Bring the look in use into view when the gallery opens.
  useEffect(() => {
    ref.current?.querySelector(".style-card.on")?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styles.length > 0, plain]);
  return (
    <div ref={ref} className={plain ? "style-gallery" : "style-gallery frames"} role="radiogroup" aria-label="Caption style">
      {styles.map((s) => {
        const img = previewFor(s, plain) ?? live(s);
        const on = s.id === value;
        const tag = kindLabel(s);
        return (
          <div key={s.id} className={on ? "style-card on" : "style-card"}>
            <button
              role="radio"
              aria-checked={on}
              className="style-card-pick"
              onClick={() => onChange(s.id)}
              disabled={disabled}
              data-sound="select"
            >
              <span className="style-card-name">
                {s.name}
                {tag && <small>{tag}</small>}
              </span>
              <span className="style-card-art">
                {img ? (
                  <img src={img} srcSet={plain ? `${img} 2x` : undefined} alt="" loading="lazy" />
                ) : (
                  <span className="style-card-blank">Drawing…</span>
                )}
              </span>
              {s.description && <span className="style-card-desc">{s.description}</span>}
            </button>
            <button className="style-card-edit small" onClick={() => onCustomise(s.id)} disabled={disabled} title="Change the font, colours, words and position">
              Customise
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** P3/P4: any clip → captioned 9:16 short (landscape clips are reframed) in DaVinci Resolve, then draft posts. */
export default function Shorts({
  group,
  onCompose,
  onOpenSettings,
}: {
  group: Group;
  onCompose: (file: string) => void;
  onOpenSettings: () => void;
}) {
  const [check, setCheck] = useState<ShortsCheck | null>(cache.checks[group.id] ?? null);
  const [clips, setClips] = useState<string[]>([]);
  const [language, setLanguage] = useState("en");
  const [captions, setCaptions] = useState(true);
  const [styles, setStyles] = useState<CaptionStyle[]>([]);
  const [styleId, setStyleId] = useState(shortsPrefs.captionStyle(group.id));
  const [installing, setInstalling] = useState(false);
  const [editing, setEditing] = useState(false);
  const [plain, setPlain] = useState(!bgPref.get());
  const [layout, setLayout] = useState<"auto" | "follow" | "wide" | "centre">("auto");
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [report, setReport] = useState<ShortsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const logRef = useRef<HTMLPreElement>(null);
  const sideRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // Use the launch-time check; only run it now if it hasn't finished yet.
    warmShortsCheck(group.id)
      .then(setCheck)
      .catch((e) => setError(String(e)));
    setStyleId(shortsPrefs.captionStyle(group.id));
    api
      .captionStyles(group.id)
      .then(setStyles)
      .catch(() => setStyles([]));
    const un = listen<string>("shorts-log", (e) => setLog((l) => [...l.slice(-400), e.payload]));
    return () => {
      un.then((f) => f()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.id]);
  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight);
  }, [log]);
  // Opening or closing the editor starts the caption panel at its top.
  useEffect(() => {
    sideRef.current?.scrollTo(0, 0);
    if (editing) sideRef.current?.scrollIntoView({ block: "nearest" });
  }, [editing]);

  async function pickClips() {
    const picked = await open({ multiple: true, filters: [{ name: "Video", extensions: ["mp4", "mov", "m4v", "mkv", "mxf", "avi", "mts", "braw"] }] });
    if (!picked) return;
    const list = Array.isArray(picked) ? picked : [picked];
    setClips((c) => [...new Set([...c, ...list])]);
  }

  /** Uploads one finished short and saves it in Postiz as a draft for every account in the group. */
  async function addDraft(output: string, name: string) {
    setDrafts((d) => ({ ...d, [output]: "Adding draft…" }));
    try {
      const accounts = (await api.listAccounts(group.id)).data.filter((a) => !a.disabled);
      if (accounts.length === 0) throw new Error("No connected accounts in this group");
      const media = await api.uploadMedia(group.id, output);
      const when = new Date();
      when.setDate(when.getDate() + 1);
      when.setHours(12, 0, 0, 0);
      await api.createPost(group.id, {
        integrationIds: accounts.map((a) => a.id),
        content: name,
        title: name,
        mode: "draft",
        date: when.toISOString(),
        media: [media],
      });
      setDrafts((d) => ({ ...d, [output]: "Draft added to the schedule" }));
    } catch (e) {
      setDrafts((d) => ({ ...d, [output]: `Draft failed: ${e}` }));
    }
  }

  async function run() {
    setRunning(true);
    setError(null);
    setReport(null);
    setLog([]);
    try {
      const noRender = shortsPrefs.stopBeforeRender();
      const r = await api.runShorts(group.id, {
        clips,
        language,
        noCaptions: !captions,
        noReframe: layout === "centre",
        noRender,
        layout: layout === "centre" ? "auto" : layout,
        captionStyle: chosen?.id,
        ...(captions ? censorPrefs.forRun() : {}),
      });
      setReport(r);
      setDrafts({});
      if (shortsPrefs.asDrafts() && !noRender) {
        for (const c of r.clips) if (c.output) await addDraft(c.output, c.name ?? base(c.source).replace(/\.[^.]+$/, ""));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  const ready = !!check && !check.problem;
  // The saved pick if it still exists, else the group's own style, else the house style.
  const chosen = styles.find((s) => s.id === styleId) ?? styles.find((s) => s.kind === "group") ?? styles.find((s) => s.kind === "house") ?? styles[0];
  const needsPillow = !!check && !!check.python && check.pillow === false && chosen?.kind !== "group";

  async function installPillow() {
    setInstalling(true);
    try {
      await api.installPillow();
      const c = await api.checkShorts(group.id);
      cache.checks[group.id] = c;
      setCheck(c);
    } catch (e) {
      setError(String(e));
    } finally {
      setInstalling(false);
    }
  }

  return (
    <section>
      <header className="view-head">
        <div>
          <h1>Make shorts</h1>
          <p className="muted">{group.name} · captions for any clip, and landscape clips become portrait, made in DaVinci Resolve</p>
        </div>
        <div className="row">
          <button onClick={onOpenSettings} data-sound="select">
            <span aria-hidden>⚙</span> Shorts settings
          </button>
        </div>
      </header>

      {check?.problem && (
        <div className="banner warn row-between">
          <span>Shorts aren't ready on this computer yet. {check.problem}</span>
          <button className="small" onClick={onOpenSettings}>
            Fix in settings
          </button>
        </div>
      )}

      <div className={captions && styles.length > 0 ? "shorts-layout" : "shorts-layout single"}>
      <div className="shorts-main">
      <div className="panel">
        <h2>Clips</h2>
        {clips.length === 0 ? (
          <p className="muted">No clips picked yet.</p>
        ) : (
          <ul className="clip-list">
            {clips.map((c) => (
              <li key={c}>
                {base(c)}{" "}
                <button className="link" onClick={() => setClips(clips.filter((x) => x !== c))} disabled={running}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="options">
          <button onClick={pickClips} disabled={running}>
            Add clips…
          </button>
          <label className="inline">
            Speech
            <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running} style={{ width: "auto" }}>
              {LANGS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="inline">
            Landscape framing
            <select value={layout} onChange={(e) => setLayout(e.target.value as typeof layout)} disabled={running} style={{ width: "auto" }}>
              <option value="auto">Automatic</option>
              <option value="follow">Follow the speaker</option>
              <option value="wide">Wide (2+ people)</option>
              <option value="centre">Plain centre crop</option>
            </select>
          </label>
          <label className="inline">
            Captions
            <select value={captions ? "on" : "off"} onChange={(e) => setCaptions(e.target.value === "on")} disabled={running} style={{ width: "auto" }}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
        </div>
        <p className="muted">Portrait and square clips keep the whole picture and just get captions.</p>
        <div className="options">
          <button className="primary" onClick={run} disabled={!ready || running || clips.length === 0}>
            {running ? "Working in Resolve…" : `Make ${clips.length || ""} short${clips.length === 1 ? "" : "s"}`}
          </button>
          {running && <span className="muted">Leave Resolve open. Each clip can take a few minutes.</span>}
          {!running && shortsPrefs.stopBeforeRender() && <span className="muted">Stops before rendering (change in Shorts settings)</span>}
        </div>
        {error && <div className="banner error">{error}</div>}
        {log.length > 0 && (
          <details className="advanced" open={!!error}>
            <summary>Show details</summary>
            <pre className="log" ref={logRef}>
              {log.join("\n")}
            </pre>
          </details>
        )}
      </div>

      {report && (
        <div className="panel">
          <h2>Results</h2>
          <p className="muted">
            Saved in {report.outDir}{" "}
            <button className="link" onClick={() => revealItemInDir(report.outDir)}>
              Show folder
            </button>
          </p>
          {report.clips.length === 0 && <p className="muted">The script didn't write a report. Check the log above.</p>}
          <ul className="clip-list">
            {report.clips.map((c) => (
              <li key={c.source}>
                <strong>{c.name ?? base(c.source)}</strong> · {c.status}
                {c.reframe && <span className="muted"> · {c.reframe}</span>}
                {c.error && <span className="error-text"> · {c.error}</span>}
                {c.output && (
                  <>
                    {" "}
                    <button className="link" onClick={() => revealItemInDir(c.output!)}>
                      Show file
                    </button>{" "}
                    <button className="primary small" onClick={() => onCompose(c.output!)}>
                      Make post
                    </button>
                    {drafts[c.output] ? (
                      <span className={drafts[c.output].startsWith("Draft failed") ? "error-text" : "muted"}> · {drafts[c.output]}</span>
                    ) : (
                      <>
                        {" "}
                        <button className="small" onClick={() => addDraft(c.output!, c.name ?? base(c.source))}>
                          Add as draft
                        </button>
                      </>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      </div>

      {captions && styles.length > 0 && (
        <aside ref={sideRef} className="panel caption-side" aria-label="Caption style">
          {editing && chosen ? (
            <CaptionStyleEditor
              key={chosen.id}
              group={group}
              from={chosen}
              plain={plain}
              onClose={() => setEditing(false)}
              onSaved={(saved) => {
                setStyles((all) => [saved, ...all.filter((x) => x.id !== saved.id)]);
                setStyleId(saved.id);
                shortsPrefs.setCaptionStyle(group.id, saved.id);
                setEditing(false);
              }}
              onDeleted={(id) => {
                setStyles((all) => all.filter((x) => x.id !== id));
                setStyleId("");
                setEditing(false);
              }}
            />
          ) : (
            <>
              <div className="row-between">
                <h2>Caption style</h2>
                <div className="segmented" role="group" aria-label="Preview background">
                  <button className={plain ? "on" : ""} aria-pressed={plain} onClick={() => (setPlain(true), bgPref.set(false))}>
                    Just the words
                  </button>
                  <button className={plain ? "" : "on"} aria-pressed={!plain} onClick={() => (setPlain(false), bgPref.set(true))}>
                    On a video
                  </button>
                </div>
              </div>
              {chosen && (
                <p className="muted caption-side-chosen">
                  Using <strong>{chosen.name}</strong>. Pick another below, or{" "}
                  <button className="link" onClick={() => setEditing(true)} disabled={running}>
                    customise it
                  </button>
                  .
                </p>
              )}
              {needsPillow && (
                <div className="banner warn row-between">
                  <span>This look needs a small free add-on for Python (Pillow). Without it you get plain captions.</span>
                  <button className="small" onClick={installPillow} disabled={installing}>
                    {installing ? "Installing…" : "Install it"}
                  </button>
                </div>
              )}
              <CaptionStyleGallery
                groupId={group.id}
                styles={styles}
                value={chosen?.id ?? ""}
                plain={plain}
                disabled={running}
                onChange={(id) => {
                  setStyleId(id);
                  shortsPrefs.setCaptionStyle(group.id, id);
                }}
                onCustomise={(id) => {
                  setStyleId(id);
                  shortsPrefs.setCaptionStyle(group.id, id);
                  setEditing(true);
                }}
              />
            </>
          )}
        </aside>
      )}
      </div>
    </section>
  );
}
