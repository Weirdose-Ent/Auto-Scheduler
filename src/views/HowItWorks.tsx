import { useEffect, useState } from "react";
import { api, CaptionStyle, Group } from "../api";

/** Settings → How it works: the short explanations that used to sit on the screens themselves. */
export default function HowItWorks({ group }: { group: Group | null }) {
  const [styles, setStyles] = useState<CaptionStyle[]>([]);
  const groupId = group?.id;
  useEffect(() => {
    if (!groupId) return;
    let live = true;
    api
      .captionStyles(groupId)
      .then((s) => live && setStyles(s))
      .catch(() => live && setStyles([]));
    return () => {
      live = false;
    };
  }, [groupId]);
  const looks = styles.filter((s) => s.description);

  return (
    <div className="panel how-it-works">
      <h2>How it works</h2>

      <h3>Best times, on Schedule</h3>
      <ul>
        <li>It starts as a general guide, then blends in your own numbers once you have 8 posts with views in the last 90 days.</li>
        <li>A dot marks a time you've posted at before.</li>
        <li>Times are in this computer's time zone.</li>
      </ul>

      <h3>Trial reels, in New post</h3>
      <ul>
        <li>Instagram shows them to people who don't follow you first, so you can test a video away from your followers' feeds.</li>
        <li>Instagram only takes them from accounts with 200 or more followers, so the option is blocked for smaller ones.</li>
        <li>With a Meta access token in Settings → Groups → Advanced, the follower count is checked for you.</li>
      </ul>

      <h3>Make shorts</h3>
      <ul>
        <li>Landscape clips become 9:16 shorts with captions, made in DaVinci Resolve.</li>
        <li>Portrait and square clips keep the whole picture and just get captions.</li>
        <li>Captions always stay clear of the TikTok, Reels, Shorts and Facebook buttons.</li>
      </ul>
      {looks.length > 0 && (
        <details className="advanced">
          <summary>What each caption style looks like</summary>
          <dl>
            {looks.map((s) => (
              <div key={s.id}>
                <dt>{s.name}</dt>
                <dd>{s.description}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}

      <h3>To-Do and Timeline</h3>
      <ul>
        <li>"Synced" means everyone in the group with the shared calendar set up has the same list.</li>
      </ul>
    </div>
  );
}
