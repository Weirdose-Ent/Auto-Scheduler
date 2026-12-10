import { invoke } from "@tauri-apps/api/core";

export type Group = { id: string; name: string; server: string; customerId?: string | null };
export type GroupWithKey = Group & { hasApiKey: boolean };

export type Account = {
  id: string;
  name: string;
  identifier: string;
  picture?: string | null;
  disabled: boolean;
  profile?: string | null;
};

export type PostState = "QUEUE" | "PUBLISHED" | "ERROR" | "DRAFT";

export type Post = {
  id: string;
  content: string;
  publishDate: string;
  releaseURL?: string | null;
  state: PostState;
  error?: string | null;
  integration: { id: string; providerIdentifier?: string; name?: string; picture?: string };
};

export type Media = { id: string; path: string; thumbnailTimestamp?: number };

export type PlatformOptions = {
  youtubePrivacy?: "public" | "unlisted" | "private";
  youtubeMadeForKids?: boolean;
  youtubeTags?: string[];
  youtubeThumbnail?: Media | null;
  tiktokPrivacy?: "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "FOLLOWER_OF_CREATOR" | "SELF_ONLY";
  tiktokAllowComments?: boolean;
  tiktokAllowDuet?: boolean;
  tiktokAllowStitch?: boolean;
  instagramPostType?: "post" | "story";
  instagramCollaborators?: string[];
  coverSeconds?: number | null;
};

export type AnalyticsSeries = {
  label: string;
  data: { total: string | number; date: string }[];
  percentageChange?: number;
};

export type NewPost = {
  integrationIds: string[];
  content: string;
  mode: "schedule" | "draft" | "now";
  date: string;
  media: Media[];
  title?: string;
  options?: PlatformOptions;
};

export type Cached<T> = { data: T; offline: boolean; error?: string | null };

export const api = {
  listGroups: () => invoke<Group[]>("list_groups"),
  getGroup: (groupId: string) => invoke<GroupWithKey>("get_group", { groupId }),
  saveGroup: (group: Group, apiKey?: string) => invoke<Group>("save_group", { group, apiKey }),
  deleteGroup: (groupId: string) => invoke<void>("delete_group", { groupId }),
  testConnection: (groupId: string) => invoke<boolean>("test_connection", { groupId }),
  listAccounts: (groupId: string) => invoke<Cached<Account[]>>("list_accounts", { groupId }),
  listPosts: (groupId: string, start: Date, end: Date) =>
    invoke<Cached<Post[]>>("list_posts", { groupId, start: start.toISOString(), end: end.toISOString() }),
  createPost: (groupId: string, post: NewPost) => invoke<unknown>("create_post", { groupId, post }),
  deletePost: (groupId: string, postId: string) => invoke<void>("delete_post", { groupId, postId }),
  uploadMedia: (groupId: string, path: string) => invoke<Media>("upload_media", { groupId, path }),
  retryPost: (groupId: string, postId: string, when?: Date) =>
    invoke<unknown>("retry_post", { groupId, postId, when: when?.toISOString() ?? null }),
  retriedPosts: (groupId: string) => invoke<string[]>("retried_posts", { groupId }),
  accountAnalytics: (groupId: string, accountId: string, days: number) =>
    invoke<Cached<AnalyticsSeries[] | null>>("account_analytics", { groupId, accountId, days }),
  postAnalytics: (groupId: string, postId: string, days: number) =>
    invoke<AnalyticsSeries[] | null>("post_analytics", { groupId, postId, days }),
};

export const PLATFORM_LABEL: Record<string, string> = {
  instagram: "Instagram",
  "instagram-standalone": "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube",
};

export const platformName = (id?: string) => (id ? PLATFORM_LABEL[id] ?? id : "Unknown");
