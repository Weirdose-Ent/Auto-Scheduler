import type { Post } from "../api";

export const plainCaption = (p: Post) => p.content.replace(/<[^>]+>/g, "").trim();

/** Letters and numbers only, so "Out now!" and "Out now (live)" start the same. */
const start = (p: Post) =>
  plainCaption(p)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .slice(0, 12);

const minute = (p: Post) => Math.floor(new Date(p.publishDate).getTime() / 60000);

/**
 * One group per video: posts going out in the same minute, to different accounts, whose
 * captions start the same way. Postiz doesn't say which posts belong together, so when in
 * doubt they stay apart. Drafts never join posts that are really going out.
 */
export function groupPosts(posts: Post[]): Post[][] {
  const groups: Post[][] = [];
  for (const p of posts) {
    const s = start(p);
    const g =
      s &&
      groups.find(
        ([first, ...rest]) =>
          minute(first) === minute(p) &&
          start(first) === s &&
          (first.state === "DRAFT") === (p.state === "DRAFT") &&
          ![first, ...rest].some((x) => x.integration.id === p.integration.id),
      );
    if (g) g.push(p);
    else groups.push([p]);
  }
  return groups;
}
