import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { localServer } from "./lib/newPost";

let running = 0;
/** Is the app in the middle of something (an upload, a shorts run, a save)? */
export const isBusy = () => running > 0;

const invoke: typeof tauriInvoke = async (...args) => {
  running += 1;
  try {
    return await tauriInvoke(...args);
  } finally {
    running -= 1;
  }
};

export type Group = {
  id: string;
  name: string;
  server: string;
  customerId?: string | null;
  calendarUrl?: string | null;
  calendarUser?: string | null;
  calendarPrefix?: string | null;
};
export type GroupWithKey = Group & { hasApiKey: boolean; hasCalendarPassword: boolean; hasMetaToken: boolean; sharesWorkspaceWith: string[] };
/** A group Daily Dose hosts: who I am in it, and everyone in it. */
export type HostedPerson = { id: string; name: string; role: "owner" | "member"; joinedAt?: number | null };
export type HostedGroup = { me: HostedPerson; people: HostedPerson[] };
export type SyncStatus = { enabled: boolean; lastSync?: string | null; error?: string | null };

/** Research Technologies, published by Claude about once a day (format: research/README.md). */
export type ResearchSection = "trending" | "working" | "hooks" | "howto";
export type ResearchEntry = {
  id: string;
  section: ResearchSection;
  title: string;
  summary: string;
  tryThis?: string;
  example?: string;
  steps?: string[];
  platforms?: string[];
  added: string;
  sources: { title: string; url: string }[];
};
export type ResearchFeed = { version: 1; updated: string; headline?: string; entries: ResearchEntry[] };
export type ResearchState = { feed: ResearchFeed | null; checkedAt?: string | null; error?: string | null; enabled: boolean };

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
  /** Platform settings as stored in Postiz: an object, or the same as JSON text. */
  settings?: Record<string, unknown> | string | null;
};

/** What Edit post can change. The rest of the post stays as it was. */
export type PostEdit = { content: string; mode: "schedule" | "draft"; date: string; media: Media[]; title?: string };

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
  /** Post straight to TikTok instead of sending an inbox draft (team default). */
  tiktokDirectPost?: boolean;
  /** TikTok "Disclose commercial content" switch, and what the post promotes. */
  tiktokCommercial?: boolean;
  tiktokYourBrand?: boolean;
  tiktokBrandedContent?: boolean;
  instagramPostType?: "post" | "story";
  instagramCollaborators?: string[];
  instagramTrial?: boolean;
  instagramGraduation?: "SS_PERFORMANCE" | "MANUAL";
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
  /** Captions that differ from `content`, by platform id. */
  captions?: Record<string, string>;
  options?: PlatformOptions;
};

export type TodoStep = { title: string; done: boolean; action?: string | null };

export type Todo = {
  id: string;
  title: string;
  done: boolean;
  due?: string | null;
  assignee?: string | null;
  notes?: string | null;
  steps: TodoStep[];
  timelineId?: string | null;
  postId?: string | null;
  postAt?: string | null;
  updatedAt?: string | null;
  project?: string | null;
};

export type TimelineKind = "event" | "campaign" | "date";

export type TimelineItem = {
  id: string;
  title: string;
  kind: TimelineKind;
  start: string;
  end?: string | null;
  notes?: string | null;
  postId?: string | null;
  postAt?: string | null;
  updatedAt?: string | null;
  project?: string | null;
};

/** What "Schedule this" hands to New post: a starting caption, a day, and the item to link back to. */
export type PostDraft = {
  caption: string;
  date?: string | null;
  /** "HH:MM" on that date, e.g. from the best-time heatmap. Midday when left out. */
  time?: string | null;
  source?: { kind: "todo" | "timeline"; id: string; title: string };
  project?: string | null;
};

export const draftFromTodo = (t: Todo): PostDraft => ({
  caption: t.notes ?? t.title,
  date: t.due ?? null,
  source: { kind: "todo", id: t.id, title: t.title },
  project: t.project ?? null,
});

export const draftFromItem = (i: TimelineItem): PostDraft => ({
  caption: i.notes ?? i.title,
  date: i.start,
  source: { kind: "timeline", id: i.id, title: i.title },
  project: i.project ?? null,
});

export type CreatedPost = { postId: string; integration: string };

export type PostRow = {
  postId: string;
  accountId: string;
  accountName?: string | null;
  platform?: string | null;
  published: string;
  caption: string;
  url?: string | null;
  metrics: Record<string, number>;
};
export type PostTable = { refreshedAt?: string | null; labels: string[]; rows: PostRow[] };
export type RefreshResult = { refreshedAt: string; accounts: number; posts: number; problems: string[] };
export type ReauthItem = {
  accountId: string;
  name: string;
  platform: string;
  status: "expired" | "soon" | "ok";
  connectedSince?: string | null;
  due?: string | null;
  daysLeft?: number | null;
};

export type Cached<T> = { data: T; offline: boolean; error?: string | null };

export type PhoneSiteInfo = {
  accountId?: string | null;
  namespaceId?: string | null;
  hasToken: boolean;
  status: { lastPublished?: string | null; groups: number; offline: string[]; error?: string | null };
};

export type Acceptance = { name: string; version: string; acceptedAt: string };
export type PolicyStatus = { version: string; privacyUrl: string; termsUrl: string; accepted: boolean; last?: Acceptance | null; history: Acceptance[] };

export type OverviewItem = {
  category: string;
  total: number;
  byPlatform: Record<string, number>;
  daily: Record<string, number>;
  dailyByPlatform: Record<string, Record<string, number>>;
};

export const api = {
  createInvite: (groupId: string, calendarUser?: string, calendarPassword?: string) =>
    invoke<{ code: string; passcode: string }>("create_invite", { groupId, calendarUser, calendarPassword }),
  acceptInvite: (code: string, passcode: string) => invoke<Group>("accept_invite", { code, passcode }),
  /** Null in builds without hosted groups (src-tauri/src/hosted.rs). */
  hostedUrl: () => invoke<string | null>("hosted_url"),
  hostedHost: (code: string, groupName: string, name: string, email: string) => invoke<Group>("hosted_host", { code, groupName, name, email }),
  hostedJoin: (code: string, name: string) => invoke<Group>("hosted_join", { code, name }),
  hostedGroup: (groupId: string) => invoke<HostedGroup>("hosted_group", { groupId }),
  hostedInvite: (groupId: string) => invoke<string>("hosted_invite", { groupId }),
  hostedRemovePerson: (groupId: string, personId: string) => invoke<void>("hosted_remove_person", { groupId, personId }),
  hostedConnect: (groupId: string, platform: string) => invoke<string>("hosted_connect", { groupId, platform }),
  policyStatus: () => invoke<PolicyStatus>("policy_status"),
  acceptPolicy: (name: string, version: string) => invoke<PolicyStatus>("accept_policy", { name, version }),
  phoneSiteSettings: () => invoke<PhoneSiteInfo>("phone_site_settings"),
  savePhoneSiteSettings: (settings: { accountId?: string; namespaceId?: string }, token?: string) =>
    invoke<PhoneSiteInfo>("save_phone_site_settings", { settings, token }),
  publishPhoneSite: () => invoke<PhoneSiteInfo["status"]>("publish_phone_site"),
  listGroups: () => invoke<Group[]>("list_groups"),
  getGroup: (groupId: string) => invoke<GroupWithKey>("get_group", { groupId }),
  saveGroup: (group: Group, apiKey?: string, calendarPassword?: string, metaToken?: string) =>
    invoke<Group>("save_group", { group, apiKey, calendarPassword, metaToken }),
  syncPlanner: (groupId: string) => invoke<SyncStatus>("sync_planner", { groupId }),
  researchSaved: (groupId: string) => invoke<ResearchState>("research_saved", { groupId }),
  researchRefresh: (groupId: string) => invoke<ResearchState>("research_refresh", { groupId }),
  shortsSettings: () => invoke<ShortsSettings>("shorts_settings"),
  saveShortsSettings: (settings: ShortsSettings) => invoke<ShortsSettings>("save_shorts_settings", { settings }),
  checkShorts: (groupId: string) => invoke<ShortsCheck>("check_shorts", { groupId }),
  runShorts: (groupId: string, options: ShortsRunOptions) => invoke<ShortsReport>("run_shorts", { groupId, options }),
  captionStyles: (groupId: string) => invoke<CaptionStyle[]>("caption_styles", { groupId }),
  installPillow: () => invoke<void>("install_pillow"),
  captionStyleJson: (groupId: string, id: string) => invoke<Record<string, any>>("caption_style_json", { groupId, id }),
  captionFonts: () => invoke<FontFamily[]>("caption_fonts"),
  /** plain: just the words (transparent PNG, cropped close) instead of over a video frame. */
  previewCaptionStyle: (style: Record<string, any>, plain = false) =>
    invoke<{ image: string; missingFont?: string | null }>("preview_caption_style", { style, plain }),
  saveCaptionStyle: (name: string, style: Record<string, any>) => invoke<CaptionStyle>("save_caption_style", { name, style }),
  deleteCaptionStyle: (id: string) => invoke<void>("delete_caption_style", { id }),
  deleteGroup: (groupId: string) => invoke<void>("delete_group", { groupId }),
  testConnection: (groupId: string) => invoke<boolean>("test_connection", { groupId }),
  /** cachedOnly: the saved copy straight away, no call to Postiz (show it, then load fresh). */
  listAccounts: (groupId: string, cachedOnly = false) => invoke<Cached<Account[]>>("list_accounts", { groupId, cachedOnly }),
  listPosts: (groupId: string, start: Date, end: Date, cachedOnly = false) =>
    invoke<Cached<Post[]>>("list_posts", { groupId, start: start.toISOString(), end: end.toISOString(), cachedOnly }),
  createPost: (groupId: string, post: NewPost) => invoke<CreatedPost[]>("create_post", { groupId, post }),
  getTeam: (groupId: string) => invoke<Team>("get_team", { groupId }),
  saveTeam: (groupId: string, team: Team) => invoke<Team>("save_team", { groupId, team }),
  setPostProject: (groupId: string, postIds: string[], projectId: string | null) =>
    invoke<Team>("set_post_project", { groupId, postIds, projectId }),
  teamFile: (groupId: string) => invoke<string>("team_file", { groupId }),
  calendarLink: (groupId: string, reset = false) => invoke<string>("calendar_link", { groupId, reset }),
  linkPost: (groupId: string, kind: "todo" | "timeline", itemId: string, postId: string, postAt: string) =>
    invoke<void>("link_post", { groupId, kind, itemId, postId, postAt }),
  deletePost: (groupId: string, postId: string) => invoke<void>("delete_post", { groupId, postId }),
  editPost: (groupId: string, postId: string, edit: PostEdit) => invoke<CreatedPost>("edit_post", { groupId, postId, edit }),
  /** What's attached to a post; null when this computer doesn't know (Postiz doesn't say). */
  postMedia: (groupId: string, postId: string) => invoke<Media[] | null>("post_media", { groupId, postId }),
  exportPhoneSite: (outDir: string) =>
    invoke<{ groups: number; offline: string[] }>("export_phone_site", { outDir }),
  uploadMedia: (groupId: string, path: string) => invoke<Media>("upload_media", { groupId, path, localServer: localServer() || null }),
  retryPost: (groupId: string, postId: string, when?: Date) =>
    invoke<unknown>("retry_post", { groupId, postId, when: when?.toISOString() ?? null }),
  retriedPosts: (groupId: string) => invoke<string[]>("retried_posts", { groupId }),
  analyticsOverview: (groupId: string, days: number) => invoke<OverviewItem[]>("analytics_overview", { groupId, days }),
  accountAnalytics: (groupId: string, accountId: string, days: number, cachedOnly = false) =>
    invoke<Cached<AnalyticsSeries[] | null>>("account_analytics", { groupId, accountId, days, cachedOnly }),
  postAnalytics: (groupId: string, postId: string, days: number) =>
    invoke<AnalyticsSeries[] | null>("post_analytics", { groupId, postId, days }),
  takeDestination: () => invoke<Destination | null>("take_destination"),
  restWindow: (turn: number) => invoke<void>("rest_window", { turn }),
  setShortcut: (enabled: boolean) => invoke<void>("set_shortcut", { enabled }),
  notificationSettings: () => invoke<NotificationSettings>("notification_settings"),
  saveNotificationSettings: (settings: NotificationSettings) => invoke<void>("save_notification_settings", { settings }),
  testNotification: () => invoke<void>("test_notification"),
  refreshAnalytics: (groupId: string) => invoke<RefreshResult>("refresh_analytics", { groupId }),
  postMetricsTable: (groupId: string, days: number) => invoke<PostTable>("post_metrics_table", { groupId, days }),
  exportPostsCsv: (groupId: string, days: number, path: string) => invoke<number>("export_posts_csv", { groupId, days, path }),
  deletePlatformData: (groupId: string, platform: "youtube" | "tiktok") =>
    invoke<{ accounts: number; postNumbers: number; accountNumbers: number }>("delete_platform_data", { groupId, platform }),
  reauthStatus: (groupId: string) => invoke<ReauthItem[]>("reauth_status", { groupId }),
  markReconnected: (groupId: string, accountId: string) => invoke<void>("mark_reconnected", { groupId, accountId }),
  listTodos: (groupId: string) => invoke<Todo[]>("list_todos", { groupId }),
  saveTodo: (groupId: string, todo: Todo) => invoke<Todo>("save_todo", { groupId, todo }),
  deleteTodo: (groupId: string, todoId: string) => invoke<void>("delete_todo", { groupId, todoId }),
  listTimeline: (groupId: string) => invoke<TimelineItem[]>("list_timeline", { groupId }),
  saveTimelineItem: (groupId: string, item: TimelineItem) => invoke<TimelineItem>("save_timeline_item", { groupId, item }),
  deleteTimelineItem: (groupId: string, itemId: string) => invoke<void>("delete_timeline_item", { groupId, itemId }),
};

export const PLATFORM_LABEL: Record<string, string> = {
  instagram: "Instagram",
  "instagram-standalone": "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube",
};

export const platformName = (id?: string) => (id ? PLATFORM_LABEL[id] ?? id : "Unknown");

/** Local date as YYYY-MM-DD. */
export const isoDay = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export const STEP_ACTIONS: { id: string; label: string }[] = [
  { id: "new-post", label: "New post" },
  { id: "shorts", label: "Make shorts" },
  { id: "schedule", label: "Schedule" },
  { id: "analytics", label: "Analytics" },
  { id: "timeline", label: "Timeline" },
  { id: "settings", label: "Settings" },
];

export const KIND_LABEL: Record<TimelineKind, string> = { event: "Event", campaign: "Campaign", date: "Important date" };

export type Person = { id: string; name: string; color: string; login?: string | null; email?: string | null };
export type Project = { id: string; name: string; archived?: boolean };
export type Team = { people: Person[]; projects: Project[]; postProjects: Record<string, string>; feedToken?: string | null; updatedAt?: string | null };

export type ShortsSettings = { scriptDir?: string | null; outDir?: string | null };
export type ShortsCheck = { scriptFound: boolean; scriptDir?: string | null; resolve?: string | null; style?: string | null; python?: string | null; pillow?: boolean; problem?: string | null };
export type CaptionStyle = { id: string; name: string; description?: string | null; kind: "group" | "house" | "preset" | "custom"; preview?: string; previewPlain?: string };
export type FontFamily = { family: string; styles: string[]; bundled: boolean; files?: Record<string, string> };
export type ShortsRunOptions = { clips: string[]; noCaptions?: boolean; noReframe?: boolean; noRender?: boolean; language?: string; layout?: "auto" | "follow" | "wide"; captionStyle?: string; censor?: boolean; censorWords?: string[] };
export type ShortClip = { source: string; name?: string | null; status: string; output?: string | null; srt?: string | null; error?: string | null; reframe?: string | null };
export type ShortsReport = { outDir: string; exitCode?: number | null; clips: ShortClip[] };

/** A screen the tray menu or a clicked notification asks for. */
export type Destination = { to: string; groupId?: string | null };
export type NotificationSettings = {
  on: boolean;
  research: boolean;
  todoDone: boolean;
  todoDue: boolean;
  bestTime: boolean;
  failedPosts: boolean;
  accounts: boolean;
};
