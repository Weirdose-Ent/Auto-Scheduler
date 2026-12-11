import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { api, Group, ShortsCheck, ShortsReport, ShortsSettings } from "../api";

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

/** P3/P4: landscape clips → captioned 9:16 shorts in DaVinci Resolve, then draft posts. */
export default function Shorts({ group, onCompose }: { group: Group; onCompose: (file: string) => void }) {
  const [settings, setSettings] = useState<ShortsSettings>(cache.settings ?? {});
  const [check, setCheck] = useState<ShortsCheck | null>(cache.checks[group.id] ?? null);
  const [clips, setClips] = useState<string[]>([]);
  const [language, setLanguage] = useState("en");
  const [noCaptions, setNoCaptions] = useState(false);
  const [noReframe, setNoReframe] = useState(false);
  const [noRender, setNoRender] = useState(false);
  const [layout, setLayout] = useState<"auto" | "follow" | "wide">("auto");
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [report, setReport] = useState<ShortsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asDrafts, setAsDrafts] = useState(localStorage.getItem("shortsAsDrafts") !== "0");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const logRef = useRef<HTMLPreElement>(null);

  /** Re-checks after a folder is changed; the result replaces the saved one. */
  const recheck = () =>
    api
      .checkShorts(group.id)
      .then((c) => {
        cache.checks[group.id] = c;
        setCheck(c);
      })
      .catch((e) => setError(String(e)));
  useEffect(() => {
    // Use the launch-time check; only run it now if it hasn't finished yet.
    warmShortsCheck(group.id)
      .then((c) => {
        setSettings(cache.settings ?? {});
        setCheck(c);
      })
      .catch((e) => setError(String(e)));
    const un = listen<string>("shorts-log", (e) => setLog((l) => [...l.slice(-400), e.payload]));
    return () => {
      un.then((f) => f()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.id]);
  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight);
  }, [log]);

  async function pickFolder(key: keyof ShortsSettings) {
    const dir = await open({ directory: true });
    if (!dir || Array.isArray(dir)) return;
    const saved = await api.saveShortsSettings({ ...settings, [key]: dir });
    cache.settings = saved;
    setSettings(saved);
    recheck();
  }

  async function pickClips() {
    const picked = await open({ multiple: true, filters: [{ name: "Video", extensions: ["mp4", "mov", "m4v", "mkv", "mxf"] }] });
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
      const r = await api.runShorts(group.id, { clips, language, noCaptions, noReframe, noRender, layout });
      setReport(r);
      setDrafts({});
      if (asDrafts && !noRender) {
        for (const c of r.clips) if (c.output) await addDraft(c.output, c.name ?? base(c.source).replace(/\.[^.]+$/, ""));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  const ready = !!check && !check.problem;

  return (
    <section>
      <header className="view-head">
        <div>
          <h1>Make shorts</h1>
          <p className="muted">
            {group.name} · landscape clips become 9:16 shorts with Smart Reframe and captions in DaVinci Resolve Studio
          </p>
        </div>
      </header>

      <div className="panel shorts-setup">
        <h2>This computer</h2>
        {!check ? (
          <p className="muted">Checking this computer…</p>
        ) : (
        <div className="kv">
          <span>Shorts script folder</span>
          <span>
            {settings.scriptDir ?? (check?.scriptDir ? <em className="muted">built into the app</em> : <em className="muted">not chosen</em>)}{" "}
            <button onClick={() => pickFolder("scriptDir")}>Choose…</button>
          </span>
          <span>Save shorts in</span>
          <span>
            {settings.outDir ?? <em className="muted">the app's own folder</em>} <button onClick={() => pickFolder("outDir")}>Choose…</button>
          </span>
          <span>Caption style</span>
          <span>{check?.style ? base(check.style) : <em className="muted">none found yet</em>}</span>
          <span>DaVinci Resolve</span>
          <span>{check?.resolve ?? <em className="muted">not in the usual place (it can still work if it's installed elsewhere)</em>}</span>
          <span>Python</span>
          <span>{check?.python ?? <em className="muted">not found</em>}</span>
        </div>
        )}
        {check?.problem && <div className="banner warn">{check.problem}</div>}
        <p className="note">
          The shorts script comes with the app; choose a folder only to use your own copy. DaVinci Resolve Studio must be installed
          with scripting set to "Local" (Preferences → System → General). The group's caption style is{" "}
          <code>styles/&lt;group name&gt;.json</code>, otherwise the default style.
        </p>
      </div>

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
            Framing
            <select value={layout} onChange={(e) => setLayout(e.target.value as typeof layout)} disabled={running || noReframe} style={{ width: "auto" }}>
              <option value="auto">Automatic</option>
              <option value="follow">Follow the speaker</option>
              <option value="wide">Wide (2+ people, blurred background)</option>
            </select>
          </label>
          <label className="inline">
            <input type="checkbox" checked={noReframe} onChange={(e) => setNoReframe(e.target.checked)} disabled={running} /> Plain centre crop
          </label>
          <label className="inline">
            <input type="checkbox" checked={noCaptions} onChange={(e) => setNoCaptions(e.target.checked)} disabled={running} /> No captions
          </label>
          <label className="inline">
            <input type="checkbox" checked={noRender} onChange={(e) => setNoRender(e.target.checked)} disabled={running} /> Stop before
            rendering (check in Resolve first)
          </label>
          <label className="inline">
            <input
              type="checkbox"
              checked={asDrafts}
              onChange={(e) => {
                setAsDrafts(e.target.checked);
                localStorage.setItem("shortsAsDrafts", e.target.checked ? "1" : "0");
              }}
              disabled={running || noRender}
            />{" "}
            Add finished shorts to the schedule as drafts
          </label>
        </div>
        <div className="options">
          <button className="primary" onClick={run} disabled={!ready || running || clips.length === 0}>
            {running ? "Working in Resolve…" : `Make ${clips.length || ""} short${clips.length === 1 ? "" : "s"}`}
          </button>
          {running && <span className="muted">Leave Resolve open. Each clip can take a few minutes.</span>}
        </div>
        {error && <div className="banner error">{error}</div>}
        {log.length > 0 && (
          <pre className="log" ref={logRef}>
            {log.join("\n")}
          </pre>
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
    </section>
  );
}
