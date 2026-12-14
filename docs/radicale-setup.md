# Shared To-Do list and Timeline (Radicale)

The app keeps each group's To-Dos and Timeline on the computer. Once a group has a
calendar address, they also sync every minute (and a moment after each edit) with a
Radicale server, so every install of the app sees the same list. The same calendars
show up in Apple Calendar and Apple Reminders.

## What runs where

- Radicale runs in Docker on the Postiz PC, next to Postiz (`radicale` service in
  `docker-compose.yaml`). Data lives in `radicale/data`, settings in `radicale/config`.
- It is reached at `https://cal.weirdose.com` through the same Cloudflare Tunnel as Postiz.
- Each group gets two calendars under the shared `team` collection:
  `<prefix>-todo` (tasks, VTODO) and `<prefix>-timeline` (events, VEVENT).
  The prefix is the group's name in lower case (shown in Settings) and does not change
  if the group is renamed.

## One-time setup on the PC

1. In the Cloudflare dashboard: Zero Trust → Networks → Tunnels → the Postiz tunnel →
   Public hostnames → Add. Subdomain `cal`, domain `weirdose.com`, service
   `HTTP` `radicale:5232`.
2. In `C:\Users\Leon\postiz-docker-compose-main`, run PowerShell:
   `.\radicale-add-user.ps1`. Enter a username and a password for each teammate. The
   script stores only a bcrypt hash and starts (or restarts) Radicale.
3. Check it: open `https://cal.weirdose.com` in a browser and sign in.

## Who can open which group's calendars

`radicale/config/rights` decides this. Use `docs/radicale-rights.example`: each
group gets a section listing its people's logins, so one group's people can't open
another group's To-Dos or Timeline. Add a section when you add a group, and take a
login out when someone leaves. Someone without access sees "This calendar login
isn't allowed to open this group's shared lists" in the app.

## In the app (each computer)

Settings → Groups → edit the group → "Shared To-Do list and Timeline":

- Calendar address: `https://cal.weirdose.com/team`
- Username / password: that person's Radicale login. The password goes into the
  macOS Keychain / Windows Credential Manager, never into a file.

The To-Do and Timeline pages then show "Shared with the team · synced HH:MM".
The calendars are created automatically on first sync.

## Apple Calendar / Reminders (optional)

System Settings → Internet Accounts → Add Other Account → CalDAV account →
Account type "Manual", username and password as above, server address
`cal.weirdose.com`. The group's `-todo` list appears in Reminders and the
`-timeline` calendar in Calendar. Edits made there sync back into the app.

## How conflicts are handled

- The newest edit wins (by its last-modified time).
- Deleting something in the app deletes it on the server at the next sync, and an
  item deleted on the server is removed from the app.
- Steps on a To-Do are stored in an extra field the app reads; Apple Reminders shows
  them as a checklist in the notes.

## Backups

Everything is plain `.ics` files in `radicale/data/collections`. Copy that folder to back up.
