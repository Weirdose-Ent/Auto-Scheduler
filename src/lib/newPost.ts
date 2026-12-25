import type { Media, PlatformOptions, PostDraft } from "../api";

/** Everything typed into New post, kept while other screens are open and after a restart. */
export type SavedForm = {
  selected: string[];
  content: string;
  captions: Record<string, string>;
  perPlatform: boolean;
  title: string;
  when: string;
  mode: "schedule" | "draft";
  project: string | null;
  media: Media[];
  opts: PlatformOptions;
  tagsText: string;
  collabText: string;
  source?: PostDraft["source"];
};

const key = (groupId: string) => `newpost:${groupId}`;

export function savedForm(groupId: string): SavedForm | null {
  try {
    return JSON.parse(localStorage.getItem(key(groupId)) ?? "null");
  } catch {
    return null;
  }
}

export const saveForm = (groupId: string, form: SavedForm) => localStorage.setItem(key(groupId), JSON.stringify(form));
export const clearForm = (groupId: string) => localStorage.removeItem(key(groupId));

/** Has someone put work into it that would be a shame to lose? */
export function hasWork(groupId: string) {
  const f = savedForm(groupId);
  return !!f && (!!f.content.trim() || f.media.length > 0 || Object.values(f.captions).some((c) => c.trim()));
}

/** Where to send files too big for the internet link: the Postiz on this very computer, if there is one. */
const LOCAL = "uploads.localServer";
export const localServer = () => localStorage.getItem(LOCAL) ?? "";
export const setLocalServer = (v: string) => (v.trim() ? localStorage.setItem(LOCAL, v.trim()) : localStorage.removeItem(LOCAL));
