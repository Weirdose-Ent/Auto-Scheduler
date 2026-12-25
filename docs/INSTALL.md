# Installing Daily Dose (for the team)

About ten minutes. Ask Leon for anything marked *from Leon*.

## 1. Get the installer

From the newest release: https://github.com/Weirdose-Ent/auto-scheduler/releases/latest
(no GitHub account needed), or ask Leon to send it:

- **Windows:** `Daily.Dose_<version>_x64-setup.exe`. Run it. If SmartScreen warns,
  choose *More info → Run anyway*.
- **Mac (Apple Silicon or Intel):** `Daily.Dose_<version>_universal.dmg`. Drag Daily Dose into Applications.
  The app isn't signed yet, so the first time **right-click it → Open → Open** (on newer
  macOS: *System Settings → Privacy & Security → Open Anyway*). After that it opens normally.

**You only do this once.** From 0.5.0 the app updates itself: a green bar says *A new
version is ready*, press *Restart now*. Settings, groups and posts are kept. Profile
menu → *Updates* checks straight away. See [updates.md](updates.md).

**Had the app when it was called Auto Scheduler?** Daily Dose installs next to it
instead of over it. Your group, settings and passwords carry over by themselves.
1. Quit Auto Scheduler (tray / menu bar icon → Quit) and install Daily Dose.
2. Remove the old one. Windows: Settings → Apps → Auto Scheduler → Uninstall, and
   **leave "Delete the application data" unticked** (both names share that data).
   Mac: drag Auto Scheduler from Applications to the Bin.
3. *Open at login* turns itself on the first time Daily Dose runs.

## 2. First launch

1. **Privacy Policy and Terms.** Read both pages, type your name and tick the box.
   You're asked again only if the pages change.
2. **Join your group:** Leon sends you an **invite code** and, separately, a
   **passcode**. Paste both into the welcome screen and press *Join group*. Postiz,
   the key and the shared To-Do list and Timeline are set up for you.
3. (No invite? *Set up a group myself instead*, then fill in Advanced with the
   details *from Leon*.)
4. **Settings → Themes & accessibility:** *Open at login* and the keyboard shortcut
   (Cmd/Ctrl+Shift+Space) are on; switch them off here if you'd rather. **Settings →
   Notifications** picks what you're told about and has *Send a test*.

Keys and passwords go in the Mac Keychain / Windows Credential Manager, never in a file.

## 3. Making shorts (optional)

Only needed on computers that caption clips and turn landscape ones into 9:16 shorts.

- **DaVinci Resolve Studio** (the paid version; Smart Reframe and scripting need it).
  In Resolve: *Preferences → System → General → External scripting using: Local*.
- **Python 3**: Windows from python.org (tick "Add to PATH" and keep the `py` launcher);
  Mac: `python3` comes with the Xcode command line tools (`xcode-select --install`).
- Open **Make shorts** in the app. It shows whether Resolve, Python and your group's
  caption style were found. The script itself comes with the app.
- Finished shorts can go straight onto the Schedule as drafts (tick-box on that screen).

## 4. Phone site

Open `https://view.weirdose.com` on your phone and sign in with your team email (a
code is emailed to you). *Share → Add to Home Screen* makes it an app icon. It's view
only. Only one computer (usually Leon's) needs the Cloudflare details in
Settings → Groups → *Phone site · team only*, and it keeps the site up to date.

## Problems

- **"Postiz is offline, showing the saved copy"**: Leon's PC is off or asleep.
  Scheduled posts still go out once it's back.
- **Banner about an account's sign-in**: reconnect that account in Postiz, then press
  *Reconnected* on the banner.
- **Mac says the app is damaged**: run `xattr -cr "/Applications/Daily Dose.app"`
  in Terminal, then open it again.

## Credits

Interface sounds: "Interface Sounds" by Kenney (www.kenney.nl), CC0 1.0 (public domain). Licence file: `src/assets/sounds/LICENSE-Kenney-CC0.txt`. Turn them off in Settings → Themes & accessibility.
