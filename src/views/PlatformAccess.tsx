import { ask } from "../lib/ask";
import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, Group } from "../api";
import { LINKS } from "../lib/platformLinks";

/**
 * Settings → Connected platforms. What YouTube's Developer Policies (III.A, III.E.4)
 * and TikTok's Developer Guidelines ask for: say that the app uses their APIs, link
 * their terms, show how to take access away, and let people delete stored data.
 */
export default function PlatformAccess({ group }: { group: Group }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(platform: "youtube" | "tiktok") {
    const name = platform === "youtube" ? "YouTube" : "TikTok";
    setMsg(null);
    setError(null);
    if (!(await ask({ title: `Delete saved ${name} numbers?`, body: `This clears what Daily Dose saved for ${group.name} on this computer. Nothing on ${name} is deleted.`, yes: "Delete", danger: true }))) return;
    try {
      const r = await api.deletePlatformData(group.id, platform);
      setMsg(
        r.accounts === 0
          ? `Nothing from ${name} was saved for ${group.name}.`
          : `Deleted saved ${name} data for ${r.accounts} account${r.accounts === 1 ? "" : "s"}. Nothing on ${name} was changed. It comes back at the next refresh while the account stays connected in Postiz; remove the account in Postiz to stop that.`,
      );
    } catch (e) {
      setError(String(e));
    }
  }

  const link = (url: string, label: string) => (
    <button className="link" title={url} onClick={() => openUrl(url)}>
      {label}
    </button>
  );

  return (
    <div className="panel platform-access">
      <h2>Connected platforms</h2>
      <p className="muted">
        Daily Dose uses the YouTube API Services and TikTok's APIs (through Postiz) to post videos and read their numbers. By using
        Daily Dose with YouTube you agree to the {link(LINKS.youtubeTerms, "YouTube Terms of Service")}; Google's use of data is
        covered by the {link(LINKS.googlePrivacy, "Google Privacy Policy")}. TikTok posts follow the{" "}
        {link(LINKS.tiktokTerms, "TikTok Terms of Service")}.
      </p>
      <p className="muted">
        Saved YouTube video numbers are kept for 30 days at most. When an account is removed from Postiz, everything saved for it here
        is deleted at the next refresh, and an account left needing a reconnect for 25 days is forgotten too.
      </p>

      <div className="platform-access-rows">
        <div>
          <strong>YouTube</strong>
          <p className="note">
            Take away access at any time in your {link(LINKS.googlePermissions, "Google Account permissions")}, then remove the channel in
            Postiz.
          </p>
          <button onClick={() => remove("youtube")}>Delete saved YouTube data</button>
        </div>
        <div>
          <strong>TikTok</strong>
          <p className="note">
            Take away access in the TikTok app's security settings ({link(LINKS.tiktokApps, "TikTok's steps")}), then remove the account in
            Postiz.
          </p>
          <button onClick={() => remove("tiktok")}>Delete saved TikTok data</button>
        </div>
      </div>
      {msg && <p className="note">{msg}</p>}
      {error && <div className="banner error">{error}</div>}
    </div>
  );
}
