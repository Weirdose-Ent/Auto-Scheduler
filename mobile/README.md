# Phone site

The team can check the schedule, To-Do list, Timeline and analytics on their
phones, and change the first three. Videos are still added in the desktop app.

## How it fits together

1. The desktop app writes a read-only copy of each Group: Settings → **Export
   phone site data**. It produces:
   - `g/<groupId>/snapshot.json`, one file per Group (format in
     `src/snapshot.ts` and `src-tauri/src/snapshot.rs`). A file never holds
     another Group's data.
   - `groups.json`, the Group names for the start page.
2. That folder is uploaded next to the built site (`mobile/dist`) to Cloudflare
   Pages, e.g. `view.weirdose.com`. The site keeps working when the PC is off and
   shows "Last updated …" at the top, in orange when the copy is over a day old
   or when Postiz was off at export time.
3. Cloudflare Access (email login) keeps the site team-only. The worker then
   checks Access's signed token and only serves a group to the emails in that
   group's Team (Settings → Team → Advanced → Phone site email), published as
   `access.json` in KV. `groups.json` only lists the person's own groups. A group
   with no emails yet is only shown while it's the only group. See `docs/SECURITY.md`.

The site also has a **Working** tab (What's working, called Research before 13 Dec): the desktop app uploads one shared `research.json` (read from the team calendar server) with every publish.

The snapshot holds the schedule, To-Dos, Timeline and the last 30 days of saved
post analytics (views and likes). Hook scores show "not enough data yet" until
the formula is decided.

## Changing things from the phone

- **To-Dos and Timeline:** add, change, tick off, delete. Saved straight to the
  group's Radicale calendars, so desktop apps have them at their next sync (every minute).
- **Schedule:** change a waiting post's time or caption, keep it as a draft, or
  delete it. Done through Postiz's public API: a changed post is a new copy with the
  same video and settings, put in before the old one comes out. If Postiz doesn't
  say what's attached, the phone refuses instead of dropping the video.

When the Postiz PC is off, changes are kept online in a small Cloudflare D1 database and
every phone shows them as if they'd gone through. They're sent in order within a minute
of the PC coming back (or when anyone opens the site). A newer edit made on a computer
wins, field by field. If a change can't go through any more, for example because the post
already went out, whoever made it is told on their phone. Postiz posts anything overdue
as soon as it starts, so a change to a post due while the PC is off may come too late.

It's off until it's set up, group by group (Cloudflare → Workers & Pages →
auto-scheduler-view → Settings → Variables and secrets, production):

1. Give the site its own calendar login: run `radicale-add-user.ps1` with the username
   `phone` and a long password, add `phone` to the group's section in
   `radicale/config/rights`, and restart Radicale.
2. Add a plain variable `EDITING`:
   `{"<group id>":{"calendar":"https://cal.weirdose.com/team/weirdose","user":"phone","postiz":"https://postiz.weirdose.com","secrets":"WEIRDOSE"}}`.
   `calendar` is the calendar address plus the group's prefix, without `-todo`.
3. Add two secrets (type *Secret*): `CAL_PASSWORD_WEIRDOSE`, and `POSTIZ_KEY_WEIRDOSE`
   (leave this one out to keep the schedule view-only).
4. For changes made while the PC is off: create a D1 database, run `waiting.sql` in it,
   and bind it to the site as `WAITING`. Then create a Worker `daily-dose-nudge` from
   `cron/worker.js` with the cron trigger `* * * * *`. Without these, such changes are refused.
5. Deploy the site again: new settings only apply to the next deployment.

A second group gets its own entry, its own `secrets` name and its own two secrets.
Everyone who can open a group on the phone can change it.

## Add to Home Screen

On a phone, a pop-up offers this once, and a button at the end of every page
offers it any time (`src/install.ts`, `src/views/AddToHome.tsx`). Android browsers
based on Chrome add it on one tap; they only allow that after a tap and about 30
seconds on the site, so the pop-up waits for them. iPhones don't let a site add
itself, so the pop-up shows the steps. Neither shows once it's opened from the
Home Screen.

## Try it

```sh
npm run mobile:dev      # http://localhost:1430/#/g/demo/schedule  (made-up demo data)
npm run mobile:build    # -> mobile/dist
```

## Automatic publishing (after every sync)

The desktop app uploads every group's snapshot and `groups.json` to a Workers
KV namespace every 30 minutes while it's open (Settings → Phone site). The site's
`_worker.js` (in `mobile/public`, copied into `dist`) serves them at the same paths the site already
requests, falling back to static files if KV is empty. So the site's code only
needs deploying when it changes.

One-time setup in Cloudflare:

1. Create a KV namespace, e.g. `auto-scheduler-snapshots`.
2. Pages → auto-scheduler-view → Settings → Bindings: add a KV binding named
   `SNAPSHOTS` pointing at it (production). *Done 11 Dec: namespace
   `auto-scheduler-snapshots`, id `076632bb68d3429f910f7af48bbc2d63`.*
3. Create an API token with only **Account → Workers KV Storage → Edit**.
4. In the app: Settings → Phone site, paste the account id, the namespace id
   and the token, then **Save and publish now**.

Deploy the site (with its worker) from the `mobile` folder:

```sh
npm run mobile:build
cd mobile && npx wrangler pages deploy dist --project-name auto-scheduler-view
```

## Notifications

The bell at the top turns them on for that phone (on an iPhone, add the site to
the Home Screen first). The worker saves the phone's push address and the
signed-in email in KV under `push/sub/`. The desktop app that publishes the site
checks every 10 minutes and sends news between 8am and 10pm (that computer's
time): new To-Dos assigned to the person, To-Dos due today or overdue, and failed
posts. It only works while that app is running. The first run makes the signing
key (`push/vapid.json`); the worker never serves it.

People are matched to To-Dos by *Phone site email* in Settings → Team. While no
emails are set, everyone hears about every To-Do. Code: `src-tauri/src/push.rs`.

## Publish by hand (without KV)

```sh
npm run mobile:build
cp -r <export folder>/* mobile/dist/
npx wrangler pages deploy mobile/dist --project-name auto-scheduler-view
```

Set up Cloudflare Access on the custom domain **before** the first real
snapshot goes up, so the data is never public. `_headers` already tells search
engines not to index it.

## Still to do

- Per-account totals in the snapshot. (Hook scores are included once the
  analytics table has them.)
