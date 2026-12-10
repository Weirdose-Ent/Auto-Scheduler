# Phone site (view-only)

Requirement 9: the team can check the schedule, To-Do list, Timeline and
analytics on their phones. Nothing can be changed from the phone: edits stay in
the desktop app.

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
3. Cloudflare Access (email login) keeps the site team-only. Groups are kept
   apart by URL: Group pages and data live under `/g/<groupId>/`, so each Group
   can get its own Access application on that path, with only that Group's
   people allowed.

Schedule data is real today. To-Do, Timeline and Analytics show "nothing yet"
until those features exist in the desktop app; the snapshot format already has
room for them.

## Try it

```sh
npm run mobile:dev      # http://localhost:1430/#/g/demo/schedule  (made-up demo data)
npm run mobile:build    # -> mobile/dist
```

## Publish by hand (until the app does it on every sync)

```sh
npm run mobile:build
cp -r <export folder>/* mobile/dist/
npx wrangler pages deploy mobile/dist --project-name auto-scheduler-view
```

Set up Cloudflare Access on the custom domain **before** the first real
snapshot goes up, so the data is never public. `_headers` already tells search
engines not to index it.

## Still to do

- The desktop app uploads automatically after each sync (needs a Cloudflare API
  token stored in the OS keychain).
- Fill To-Dos, Timeline and Analytics (with hook scores) into the snapshot once
  those features land.
