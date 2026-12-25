# Daily Dose, hosted by Weirdose

The server side of the paid version. Customers install only the app, then host a
group with a code from us or join one with a code from their host.

```
app ── HTTPS ── Caddy ── gateway ─┬─ Postiz ── Postgres, Redis, Temporal
                                  └─ Radicale (To-Do and Timeline)
```

The gateway is the only way in. Each person has their own login; the gateway works out
their group from it and uses that group's own Postiz organisation and Radicale folder.
Nobody is given a Postiz key.

## Status

Tested on 25 December 2026: every container here except Postiz. A Postiz
backend built from its public source (commit 326cae9) stood in for it.

Not tested yet: the official Postiz image, signing in to a real platform, publishing a
real post, uploading a video through this server, and restoring a backup.

## Set up a server

Needs Docker, 16 GB of memory, ports 80 and 443 open, and two domain names pointing at it.

1. `cp .env.example .env`, then fill it in.
2. `docker compose up -d --build --wait`
3. In each platform's developer app, add the redirect address
   `https://<POSTIZ_DOMAIN>/integrations/social/<facebook|instagram|youtube|tiktok>`.
4. Make two codes and check the groups can't reach each other:
   ```
   docker compose exec gateway node admin.mjs host-code "Check 1"
   docker compose exec gateway node admin.mjs host-code "Check 2"
   node check-isolation.mjs https://<API_DOMAIN> <code 1> <code 2>
   ```
   Connect an account to each group and run it again without the codes, so it also tries
   posting across groups. Delete both groups before inviting anyone.
5. Run `./backup.sh <folder>` every night and copy the result off the server.

## Build the app for it

`DAILY_DOSE_HOSTED_URL=https://<API_DOMAIN> npm run tauri build`

Without that setting the app is the team version, exactly as before.

## Day to day

`docker compose exec gateway node admin.mjs` lists the commands: host codes, groups,
people, pause, resume, a new login for someone who lost theirs, and delete.

## Known gaps

- Pausing a group locks it out of the app, but posts already scheduled still go out.
- Deleting a group leaves its empty organisation and uploaded videos in Postiz, to remove by hand.
- Anyone who has an uploaded video's exact link can open it. The platforms need this to fetch it.
- Email addresses aren't checked. A host code is what lets someone sign up.
- No payments.
