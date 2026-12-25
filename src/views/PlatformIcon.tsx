import { platformName } from "../api";

/** A small one-colour mark for each platform; the name shows on hover and to screen readers. */
export function PlatformIcon({ id = "", size = 15 }: { id?: string; size?: number }) {
  const line = { fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const kind = ["instagram", "tiktok", "youtube", "facebook"].find((k) => id.startsWith(k));
  if (!kind) return <span className="chip">{platformName(id)}</span>;
  return (
    <svg className="platform-icon" width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={platformName(id)}>
      <title>{platformName(id)}</title>
      {kind === "instagram" && (
        <>
          <rect x="3" y="3" width="18" height="18" rx="5" {...line} />
          <circle cx="12" cy="12" r="4.2" {...line} />
          <circle cx="17.3" cy="6.7" r="1.2" fill="currentColor" />
        </>
      )}
      {kind === "tiktok" && <path d="M13.5 3v12.2a3.7 3.7 0 1 1-3.7-3.7M13.5 3c.3 3 2.4 5 5.5 5.2" {...line} strokeWidth={2.6} />}
      {kind === "youtube" && (
        <>
          <rect x="2" y="5" width="20" height="14" rx="4.5" {...line} />
          <path d="M10 9l5 3-5 3z" fill="currentColor" />
        </>
      )}
      {kind === "facebook" && <path d="M14 21v-8h3M14 13h-4M14 13V8.5A2.5 2.5 0 0 1 16.5 6H18" {...line} strokeWidth={2.6} />}
    </svg>
  );
}
