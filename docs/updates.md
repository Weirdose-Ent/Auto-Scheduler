# Automatic updates

Installed copies of the app update themselves. Nobody needs to visit GitHub.

## What teammates see

- About 15 seconds after the app opens, and every 6 hours while it runs, it quietly checks for a newer version.
- If there is one, it downloads in the background. When it's ready a green bar says **"A new version is ready. Restart now / Later"**.
- **Restart now** installs it and reopens the app. Posts, groups and settings are kept.
- Profile menu (bottom left) → **Updates** shows the current version and checks straight away.

## How to ship an update

1. Merge the changes into `main` as usual.
2. On GitHub: **Actions → "Release a new version" → Run workflow**.
3. Pick **patch** (fixes) or **minor** (new features) and write a line about what's new.
4. About 15–25 minutes later the release is live and every app picks it up.

Nothing goes out until the Mac and Windows builds are both finished. If the Mac build says "not acquired by Runner", GitHub had no free Mac machine. Open that run and press **Re-run failed jobs**. Don't start a new release, because that bumps the version again.

If a release is already public without its Mac app (as v0.8.0 was), run **Actions → "Add the Mac app to a release"** with that version's tag.

That workflow bumps the version, builds Mac + Windows, signs the update files and publishes a GitHub Release with `latest.json`, the file the apps read.

## The signing key

Updates are signed so the app only installs updates made by us. The private key lives in the repository secret `TAURI_SIGNING_PRIVATE_KEY` (the password secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is empty). The matching public key is in `src-tauri/tauri.conf.json` under `plugins.updater.pubkey`.

Keep a backup of the private key in a password manager. If it's lost, a new key means everyone installs the app by hand once more.

## Things to know

- Versions before automatic updates (0.2.x and older) need one last manual install from the GitHub Releases page.
- Changing the app's `identifier` (`com.weirdose.autoscheduler`) would make it a different app to the computer, with no update path and no data carried over. Renaming the app (product name, window title) is fine.
- The Mac app is unsigned, so the first install still needs right-click → Open. Updates after that install without that step.
- Windows ships as the `-setup.exe` installer only. Anyone who installed the old `.msi` should uninstall it once and install the `-setup.exe`, so updates land on the right copy.
- The first release with updates is **Daily Dose v0.5.0** (14 Dec 2026). Everyone installs that one by hand once, which also switches "Auto Scheduler" to "Daily Dose". Uninstall the old app with "Delete the application data" unticked.
- The release job checks the signing key works before it bumps the version (0.3.0 and 0.4.0 failed on a wrongly pasted key).
