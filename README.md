# Daily Dose

(Called Auto Scheduler while it was being built. The repo, web addresses and
internal ids keep the old name so existing installs keep their data.)

Desktop app for the Weirdose team to schedule short-form video to Instagram,
TikTok, Facebook and YouTube through our self-hosted Postiz
(`https://postiz.weirdose.com`). Built with Tauri v2 (Rust) and React + TypeScript.
Runs on macOS (Apple Silicon and Intel) and Windows.

Full requirements and the phase plan live in the Obsidian vault (`Auto Scheduler/`).
Teammates: see **[docs/INSTALL.md](docs/INSTALL.md)** to install and set up.

## What it does (v0.5.0, 14 Dec 2026)

- **Groups.** Each group is one set of accounts with its own Postiz API key
  (macOS Keychain / Windows Credential Manager), its own offline copy and its own
  shared calendars. Data is never combined across groups. People join a group with
  an invite code + passcode (Settings → Groups).
- **Schedule.** Week view of scheduled, posted, failed and draft posts from Postiz,
  with To-Dos and Timeline items alongside and a **Project** filter. Shows the last
  saved copy when the PC running Postiz is off.
- **New post.** Accounts, video, caption, time; per-platform options (YouTube title,
  visibility, tags, made-for-kids, thumbnail; TikTok always to the inbox as a draft;
  Instagram Reel/post/Story, collaborators, **trial reels** for accounts with 200+ followers); a different caption per
  platform; a cover frame picked from the video. A half-written post is kept.
- **Edit post.** Change a scheduled or draft post's caption, time or video, or fix a
  failed one and send it again. Postiz's API can't change a post or say what video it
  has, so the app remembers the video and swaps in a new copy (`src-tauri/src/edit.rs`).
- **Failed post alerts.** Checked every 10 minutes while the app runs.
- **Analytics.** Overview across every account, **Graphs**, a sortable per-post table
  with CSV export, history saved every 6 hours in each group's `metrics.sqlite`, and
  **hook scores** (Instagram skip rate for now).
- **To-Do and Timeline.** To-Dos with steps that open the right screen, a person and
  colour each, *Schedule this* (ticks itself when the post goes live); campaigns,
  events and dates by month. Synced for the whole team through Radicale
  (`cal.weirdose.com`, see `docs/radicale-setup.md`), plus a private calendar
  subscribe link per group for Google, Apple or Outlook Calendar.
- **Make shorts.** Any clip to a captioned 1080×1920 short with DaVinci Resolve Studio
  (landscape clips are reframed with Smart Reframe; speech-to-text), 14 caption looks named after their fonts plus a style
  editor, finished shorts as drafts. See `resolve/README.md`.
- **What's working.** Claude's daily list of trends, platform tips, hooks and how-to
  guides, read from the team calendar server; Saved and Closed today per person;
  entries leave after 14 days. See `research/README.md`.
- **Sign-in reminders.** A banner 7 days before an account's sign-in runs out
  (YouTube: every 30 days) and when Postiz says an account needs reconnecting.
- **Privacy Policy and Terms** must be accepted on first launch (again if they change).
- **Notifications, window open or not.** An hour before the day's best time to post, To-Dos
  due or finished, What's working updated, failed posts, sign-ins running out. All on by
  default; Settings → Notifications switches them off. Between 8 am and 10 pm, except failed
  posts at any time and a 7 am notice for an 8 am best time. See `src-tauri/src/reminders.rs`.
- **Easy access.** Tray / menu bar icon, Cmd/Ctrl+Shift+Space from anywhere, open at login
  (on from the first run; Settings → Themes & accessibility). In the tray there is no
  window: one closed for 10 minutes is let go to save memory (`src-tauri/src/background.rs`).
- **Updates itself** from GitHub Releases, signed. See `docs/updates.md`.
- **Phone site (view-only).** `mobile/` is a small website at `view.weirdose.com`
  showing schedule, To-Dos, Timeline, analytics and What's working, with
  notifications for To-Dos and failed posts. It redeploys
  itself from GitHub. See `mobile/README.md`.

## How it talks to Postiz

All Postiz calls are made from the Rust side (`src-tauri/src/postiz.rs`) using
the Postiz Public API: `https://<postiz>/api/public/v1`, with the raw API key in
the `Authorization` header. Get a key in Postiz under Settings → Public API.
Postiz limits post creation per hour (the `API_LIMIT` setting on the server), so
schedule several accounts in one go rather than one at a time.

## Develop

Needs Node 22 and Rust (stable). On Windows also the WebView2 runtime (built in
on Windows 11); on macOS the Xcode command line tools.

```sh
npm install
npm run tauri dev     # run the app
npm test              # Rust tests (Groups isolation, Postiz payloads)
npx tsc --noEmit      # type-check the UI
```

## Builds for the team's Macs

GitHub Actions (`.github/workflows/build.yml`) builds a universal macOS `.dmg`
and a Windows installer on every push to `main` (download from the run's Artifacts).
Real releases go out with Actions → **Release a new version**, which installed apps
pick up by themselves; see `docs/updates.md`.

The Mac build is **not signed yet** (that needs a paid Apple Developer account).
Until then, on first open: right-click the app → Open → Open. If macOS says the
app "is damaged", run `xattr -cr "/Applications/Daily Dose.app"` once.
