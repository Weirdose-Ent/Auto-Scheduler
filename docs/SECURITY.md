# Security: keeping each group's data to itself

Daily Dose is built so that **groups never share data** (requirement 10). A group
is one brand's set of accounts, for example Weirdose or a client. This page lists
every place a group's data lives, who can reach it, and what stops one group's
people reaching another's. Checked 14 Dec 2026.

## Where data lives and what protects it

| Where | What's there | Who can reach it | What keeps groups apart |
| --- | --- | --- | --- |
| The desktop app (each computer) | Cached posts, accounts, analytics, To-Dos, Timeline, team (`<app data>/groups/<id>/`) | Whoever uses that computer account | One folder per group; group ids are cleaned so a path can't escape its folder. Every command takes one group id and only touches that group. Deleting a group deletes its folder and its saved passwords. |
| OS keychain (Windows Credential Manager, macOS Keychain) | Postiz API key, calendar password, Meta token, Cloudflare token | That computer account | One entry per group. Never written to files or logs. |
| Postiz (postiz.weirdose.com, on Leon's PC via Cloudflare Tunnel) | Connected social accounts and their tokens, posts, media links | Anyone holding a Postiz API key for the workspace | **A Postiz API key opens its whole workspace.** Give each group its own Postiz workspace and key. The app warns in Settings when two groups share one. The app also drops any post or account that isn't the group's own and refuses to post to another group's account. Sign-ups are turned off (`DISABLE_REGISTRATION`). |
| Radicale (cal.weirdose.com) | Each group's To-Dos, Timeline and team list (`team/<prefix>-todo`, `team/<prefix>-timeline`) | Radicale logins | **Needs the per-group rights file** (`docs/radicale-rights.example`). Until it's in place every login can open every group's calendars. Passwords are stored as bcrypt hashes; wrong passwords are slowed down. |
| Phone site (view.weirdose.com and auto-scheduler-view.pages.dev) | Snapshot of each group; and, once editing is set up, a `phone` calendar login and the group's Postiz key as encrypted Cloudflare secrets | People Cloudflare Access lets sign in | Access checks the email; the site's worker then checks Access's signed token itself and only serves a group to the emails in that group's Team (Settings → Team → Advanced → Phone site email). `groups.json` only lists the person's own groups. A group with no emails is only shown while it is the only group. |
| Changes from the phone (`/g/<id>/live.json`, `/edit`, `/post`) | To-Dos, Timeline, scheduled posts | The same people who can open the group there | The same signed-token and Team check on every request, and only from the site's own pages. Each group has its own entry, login and key; the group's posts are limited to its own accounts. Passwords, emails and the calendar link's secret never go to the phone. |
| Changes waiting for the PC (Cloudflare D1) | Each unsent change with its sender's email, and the last lists and posts seen | The phone site's worker and whoever can open the Cloudflare account | Kept per group, deleted once sent. `/feed/apply` is open to anyone but only sends changes signed-in people already made, and answers nothing. |
| Phone notifications (KV `push/`) | Each phone's push address with the email that signed in, and which news it was sent | The phone site's worker and whoever holds the Cloudflare token | The email comes from the checked Access token. Only real push services are accepted. Messages are encrypted for the one phone. Someone removed from a group's Team stops getting its news. The worker never serves the signing key or the list. |
| Calendar links (`/feed/<secret>.ics`) | Posts, Timeline, dated To-Dos of one group | Anyone with the link | 32-character random secret, not guessable. Treat the link like a password; "Reset the link" makes the old one stop working at the next publish. |
| R2 media (media.weirdose.com) | Uploaded videos and images | Anyone with a file's address | Addresses are long and random. Media is public once posted anyway. |
| Invites | Group settings, Postiz key, the teammate's calendar login | Whoever has both the code and the passcode | AES-256-GCM, key from the passcode with PBKDF2-SHA256 (600,000 rounds). Send the code and passcode by different routes. |
| Updates | The app itself | GitHub Releases | Every update is signed; the app refuses an update that isn't. |

Other protections in the app: a strict content security policy (no remote
scripts), HTTPS required for Postiz and the calendar server, and tokens kept out
of error messages (`without_url()` on every request that carries a token in the
address).

## When someone joins

1. Add them to the group's Team, with their phone site email (Settings → Team → Advanced).
2. Make them a Radicale login (`radicale-add-user.ps1`) and add the login to their group's section of the rights file.
3. Add their email to the Cloudflare Access policy "Auto Scheduler team".
4. Send an invite from Settings → Groups (code and passcode by different routes).

## When someone leaves (do all of these the same day)

1. Remove them from the group's Team (the phone site stops showing them the group at the next publish).
2. Remove their email from the Cloudflare Access policy.
3. Remove their Radicale login from `users` and from the rights file, then restart Radicale.
4. **Make a new Postiz API key** (and replace `POSTIZ_KEY_…` in the phone site's Cloudflare settings) for the group (Postiz → Settings → Public API), paste it in Settings on each remaining computer, and send fresh invites. Their copy of the old key otherwise keeps working.
5. Reset the group's calendar link if they had it.
6. If a client group ends: delete the group in the app on every computer, delete its Postiz workspace and calendars, and return or delete the client's data as the client agreement says.

## If something leaks (a personal data breach)

1. Stop it: change the affected key or password, remove access.
2. Write down what happened, when, what data, whose.
3. If it's likely to affect people's rights (for example, someone's private messages or contact details got out), tell the ICO **within 72 hours** of finding out (ico.org.uk/report-a-breach). If it's high risk to them, tell the people too.
4. If the data belongs to a client group, tell the client straight away: they decide whether to report it.
5. Keep a record even when you don't report it.

## Still to do on the servers (not in the app)

- Put the per-group Radicale rights file in place before adding a second group.
- One Postiz workspace per group before adding a second group.
- Keep Windows, Docker images and Cloudflare Tunnel up to date on the Postiz PC; the PC's disk should be encrypted (BitLocker).
