import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Group } from "../api";
import { ask } from "../lib/ask";
import { loadTeam } from "../lib/team";

/** "Add to my calendar": a read-only link for Apple Calendar, Google Calendar or Outlook. */
export default function CalendarLink({ group }: { group: Group }) {
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPhone, setShowPhone] = useState(false);

  useEffect(() => {
    setLink(null);
    // Show the link straight away if the group already has one (it's in the shared team file).
    loadTeam(group.id)
      .then((t) => (t.feedToken ? api.calendarLink(group.id).then(setLink) : undefined))
      .catch(() => {});
  }, [group.id]);

  async function make(reset = false) {
    setError(null);
    setCopied(false);
    if (reset && !(await ask({ title: "Make a new link?", body: "The old one stops working, so anyone using it has to add the new one.", yes: "Make a new link", danger: true }))) return;
    try {
      setLink(await api.calendarLink(group.id, reset));
      loadTeam(group.id).catch(() => {});
    } catch (e) {
      setError(String(e));
    }
  }

  const webcal = link?.replace(/^https:/, "webcal:");
  return (
    <div className="panel calendar-link">
      <h2>Add to my calendar</h2>
      <p className="muted">
        See {group.name}'s posts, Timeline and To-Dos in Apple Calendar, Google Calendar or Outlook. It keeps itself up to date
        (Google checks every few hours) and is read-only, so changes are made here in the app.
      </p>
      {!link ? (
        <div className="row">
          <button className="primary" onClick={() => make(false)}>
            Make the calendar link
          </button>
        </div>
      ) : (
        <>
          <div className="row">
            <button onClick={() => openUrl(webcal!)}>Open in Apple Calendar</button>
            <button onClick={() => openUrl(`https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal!)}`)}>
              Add to Google Calendar
            </button>
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              }}
            >
              {copied ? "Link copied" : "Copy link"}
            </button>
          </div>
          <button className="link" onClick={() => setShowPhone((v) => !v)} aria-expanded={showPhone}>
            {showPhone ? "Hide" : "On an iPhone or Android phone?"}
          </button>
          {showPhone && (
            <ul className="phone-steps">
              <li>
                <strong>iPhone:</strong> Settings → Apps → Calendar → Calendar Accounts → Add Account → Other → Add Subscribed Calendar,
                then paste the link.
              </li>
              <li>
                <strong>Android:</strong> add it once in Google Calendar on a computer (the button above). It then shows in the Google
                Calendar app too.
              </li>
            </ul>
          )}
          <details className="advanced">
            <summary>The link</summary>
            <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Calendar link" />
            <p className="note">
              Anyone with this link can see this calendar, so only share it with the team. It updates when the app publishes the
              phone site (every 30 minutes while it's open on the computer that runs it).
            </p>
            <button className="danger" onClick={() => make(true)}>
              Make a new link
            </button>
          </details>
        </>
      )}
      {error && <div className="banner error">{error}</div>}
    </div>
  );
}
