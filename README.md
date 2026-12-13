# Daily Dose

(Called Auto Scheduler while it was being built. The repo, web addresses and
internal ids keep the old name so existing installs keep their data.)

Desktop app for the Weirdose team to schedule short-form video to Instagram,
TikTok, Facebook and YouTube through our self-hosted Postiz
(`https://postiz.weirdose.com`). Built with Tauri v2 (Rust) and React + TypeScript.
Runs on macOS (Apple Silicon and Intel) and Windows.

Full requirements and the phase plan live in the Obsidian vault (`Auto Scheduler/`).
Teammates: see **[docs/INSTALL.md](docs/INSTALL.md)** to install and set up.

## What works now (step 2)

- **Groups.** Each group is one set of accounts with its own Postiz API key
  (stored in the macOS Keychain / Windows Credential Manager) and an optional
  Postiz customer ID. Data is never combined across groups: every call takes one
  group, posts for accounts outside the group are dropped, posts can only be
  created for the group's own accounts, and each group's offline copy is kept in
  its own folder.
- **Schedule view.** Week view of scheduled, posted, failed and draft posts,
  read from Postiz. If the PC running Postiz is off, the last saved copy is
  shown with a notice.
- **New post.** Pick accounts, upload a video, caption, time, schedule or
  draft. TikTok always goes to the TikTok inbox as a draft (team decision).
  YouTube needs a title (defaults to the caption's first line).

- **Platform options.** YouTube title, visibility, tags, made-for-kids and
  thumbnail; TikTok who-can-view, comments, duet, stitch; Instagram Reel/post or
  Story and collaborators; a cover frame for Instagram and TikTok videos.
- **Retry failed posts.** A failed post gets a Retry button that sends the same
  caption, video and settings to that account again straight away. The failed
  post stays so its error remains visible, marked "Retried".
- **Analytics.** Per-account numbers from Postiz for 7, 30 or 90 days, with the
  change against the previous period. Kept per group for offline viewing.

- **Analytics history.** Every 6 hours while the app is open (and on
  "Refresh now"), account and per-post numbers are saved into a small SQLite
  file in each group's own folder, so history builds up and works offline. The
  Posts tab is a sortable per-post table with a platform filter and CSV export.
- **To-Do list.** To-Dos with due date, who, notes and steps. A step can open a
  screen in the app (e.g. New post). Filters: open, due today, done.
- **Timeline.** Campaigns (date ranges), events and important dates, shown
  month by month next to To-Dos with due dates and scheduled posts.
- **Sign-in reminders.** A banner warns 7 days before an account's sign-in runs
  out (YouTube: every 30 days) and when Postiz says an account needs
  reconnecting.
- **Easy access.** Menu bar / tray icon (Open, New post, Today's To-Dos, Quit),
  Cmd/Ctrl+Shift+Space from anywhere, optional open at login. Closing the window
  keeps the app running in the tray.

To-Dos and the Timeline are saved per group on each computer for now. Shared
sync between everyone's installs goes through Radicale (decision `dec-sync`),
see `docs/radicale-setup.md`.

- **Phone site (view-only).** `mobile/` is a small website for phones that
  shows each group's schedule, To-Do list, Timeline and analytics without any
  editing. The desktop app exports the data (Settings → Export phone site data).
  See `mobile/README.md`.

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
and a Windows installer on every push to `main`. Download them from the run's
Artifacts. Push a tag like `v0.1.0` to get a draft GitHub Release instead.

The Mac build is **not signed yet** (that needs a paid Apple Developer account).
Until then, on first open: right-click the app → Open → Open. If macOS says the
app "is damaged", run `xattr -cr "/Applications/Daily Dose.app"` once.
