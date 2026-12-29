import { useMemo, useState } from "react";
import { platformKey, platformName, Snapshot, SnapshotPost } from "../snapshot";
import { dayKey, dayLabel, plainText, time } from "../format";
import { captionText, Editor, localInput } from "../edit";
import Sheet, { EditIcon, Field } from "./Sheet";

const STATE_LABEL: Record<string, string> = { QUEUE: "Scheduled", PUBLISHED: "Posted", ERROR: "Failed", DRAFT: "Draft" };

/** Not gone out yet, and not in the next few minutes. */
const canChange = (p: SnapshotPost) => p.state === "DRAFT" || (p.state === "QUEUE" && new Date(p.publishDate).getTime() > Date.now() + 3 * 60 * 1000);

export default function ScheduleView({ snap, edit }: { snap: Snapshot; edit: Editor | null }) {
  const [editing, setEditing] = useState<SnapshotPost | null>(null);
  const [note, setNote] = useState<string | undefined>();
  const [showPast, setShowPast] = useState(false);
  const [platform, setPlatform] = useState<string>("all");
  const accounts = useMemo(() => new Map(snap.accounts.map((a) => [a.id, a])), [snap]);
  const platforms = useMemo(() => [...new Set(snap.accounts.map((a) => platformKey(a.platform)))], [snap]);

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const posts = snap.posts
    .filter((p) => platform === "all" || platformKey(accounts.get(p.accountId)?.platform) === platform)
    .filter((p) => showPast || new Date(p.publishDate) >= startOfToday)
    .sort((a, b) => a.publishDate.localeCompare(b.publishDate));

  const days: { key: string; date: Date; items: typeof posts }[] = [];
  for (const p of posts) {
    const d = new Date(p.publishDate);
    const k = dayKey(d);
    const last = days[days.length - 1];
    if (last?.key === k) last.items.push(p);
    else days.push({ key: k, date: d, items: [p] });
  }

  const failed = snap.posts.filter((p) => p.state === "ERROR").length;

  return (
    <section>
      <h1>Schedule</h1>
      {failed > 0 && <div className="banner danger">{failed} post{failed === 1 ? "" : "s"} failed. Check the desktop app.</div>}
      {note && <div className="banner" role="status">{note}</div>}
      <div className="filters" role="group" aria-label="Platform">
        <button className={platform === "all" ? "pill on" : "pill"} onClick={() => setPlatform("all")}>All</button>
        {platforms.map((p) => (
          <button key={p} className={platform === p ? "pill on" : "pill"} onClick={() => setPlatform(p)}>
            {platformName(p)}
          </button>
        ))}
      </div>
      <button className="link-btn" onClick={() => setShowPast(!showPast)}>
        {showPast ? "Hide earlier posts" : "Show earlier posts"}
      </button>

      {days.length === 0 && <div className="empty">Nothing scheduled{showPast ? "" : " from today on"}.</div>}
      {days.map((d) => (
        <div key={d.key} className="day">
          <h2 className="day-head">{dayLabel(d.date)}</h2>
          {d.items.map((p) => {
            const acct = accounts.get(p.accountId);
            const pk = platformKey(acct?.platform);
            return (
              <article key={p.id} className={`card post state-${p.state.toLowerCase()}`}>
                <div className="post-top">
                  <span className="time">{time(p.publishDate)}</span>
                  <span className={`chip ${pk}`}>{platformName(pk)}</span>
                  <span className={`state s-${p.state.toLowerCase()}`}>{STATE_LABEL[p.state] ?? p.state}</span>
                  {edit?.canPost && canChange(p) && <button className="icon-btn quiet corner" onClick={() => setEditing(p)} aria-label={`Change the ${time(p.publishDate)} ${platformName(pk)} post`}><EditIcon /></button>}
                </div>
                <div className="acct">{acct?.name ?? "Unknown account"}</div>
                <p className="caption">{plainText(p.caption) || <em className="muted">No caption</em>}</p>
                {p.error && <p className="post-error">{p.error}</p>}
                {p.url && (
                  <a className="small-link" href={p.url} target="_blank" rel="noopener noreferrer">
                    Open on {platformName(pk)}
                  </a>
                )}
              </article>
            );
          })}
        </div>
      ))}
      {edit && editing && (
        <PostForm post={editing} platform={platformName(platformKey(accounts.get(editing.accountId)?.platform))} edit={edit} onNote={setNote} onClose={() => setEditing(null)} />
      )}
    </section>
  );
}

function PostForm({ post, platform, edit, onNote, onClose }: { post: SnapshotPost; platform: string; edit: Editor; onNote: (n?: string) => void; onClose: () => void }) {
  const [before] = useState(() => ({ when: localInput(post.publishDate), caption: captionText(post.caption), held: post.state === "DRAFT" }));
  const [when, setWhen] = useState(before.when);
  const [caption, setCaption] = useState(before.caption);
  const [held, setHeld] = useState(before.held);

  async function save() {
    const id = post.id;
    const notes: (string | undefined)[] = [];
    // Hold it first, so a post being taken out of the schedule can't slip out meanwhile.
    if (held && !before.held) notes.push(await edit.changePost(id, { op: "hold" }));
    if (when !== before.when || caption !== before.caption) {
      notes.push(
        await edit.changePost(id, {
          op: "change",
          ...(when !== before.when && { date: new Date(when).toISOString() }),
          ...(caption !== before.caption && { caption }),
          ...(!held && before.held && { schedule: true }),
        }),
      );
    } else if (!held && before.held) notes.push(await edit.changePost(id, { op: "resume" }));
    onNote(notes.find(Boolean));
  }

  return (
    <Sheet title={`${platform} post`} onClose={onClose} onSave={save} canSave={!!when} onDelete={async () => onNote(await edit.changePost(post.id, { op: "delete" }))} deleteAsk="Tap again to take it out of the schedule">
      <Field label="When">
        <input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} />
      </Field>
      <Field label="Caption">
        <textarea rows={6} value={caption} maxLength={10000} onChange={(e) => setCaption(e.target.value)} />
      </Field>
      <label className="switch-row">
        <span>Keep as a draft</span>
        <input type="checkbox" checked={held} onChange={(e) => setHeld(e.target.checked)} />
      </label>
    </Sheet>
  );
}
