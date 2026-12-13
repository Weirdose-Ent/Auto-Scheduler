# What's working feed

The **What's working** screen (called Research Technologies until 13 Dec) in the app shows what's trending in
short-form, what's working, hooks that are taking off and how-to guides for
editing effects. Claude researches and publishes it about once a day from a
scheduled task in the cloud, so nobody's PC does the research.

## Where it lives

A property called `research` (namespace `https://weirdose.com/ns/autoscheduler`)
on `https://cal.weirdose.com/team/research/`, the same Radicale server the
To-Do list and Timeline sync through. The app reads it with the group's
calendar login (`src-tauri/src/research.rs`), keeps a copy so the screen opens
instantly, and checks for a newer one each time the screen opens. It costs
nothing extra and stays team-only: no public URL, no new keys.

`feed.json` in this folder is a copy of the first edition, for reference only.
The live copy is on the server: `python3 research/publish.py --show`.

## Format

```jsonc
{
  "version": 1,
  "updated": "2026-12-11T20:00:00Z",        // when this edition was published
  "headline": "One plain sentence on what's new today.",
  "entries": [{
    "id": "2026-12-11-short-slug",           // unique, never reused
    "section": "trending" | "working" | "hooks" | "howto",
    "title": "Short and plain",
    "summary": "One or two sentences anyone can follow. No jargon.",
    "tryThis": "Optional: what the team could do with it",
    "example": "Optional (hooks): an example line, ideally music/artist themed",
    "steps": ["Required for howto: one action per step, with menu names"],
    "platforms": ["tiktok", "instagram", "youtube", "facebook"],
    "added": "2026-12-11",                   // newest date gets "New today" (if within 2 days); dropped after 14 days
    "sources": [{ "title": "Site: article title", "url": "https://…" }]
  }]
}
```

Rules `publish.py` checks: every entry has at least one https source, how-to
entries have steps, at most 60 entries, ids are unique. Before checking, it
drops entries whose `added` date is more than 14 days old, and the app hides
any it still finds, so the list resets every fortnight.

## Saved and closed (per person, in the app)

Each card has a bookmark and an ✕. Both are kept on that computer or phone
only (`src/lib/researchPicks.ts`, browser storage), never on the server.
Saving keeps a full copy of the card, so it stays in the Saved tab after the
feed drops it. Closing hides the card; it is listed under Closed today until
midnight so it can be brought back, then stays hidden.

## Publishing by hand

```sh
python3 research/publish.py feed.json --check   # check only
python3 research/publish.py feed.json           # check, publish, read back
```

Needs `CALDAV_USER` / `CALDAV_PASSWORD` (any team calendar login) unless run in
Claude's cloud environment, where the login for cal.weirdose.com is added
automatically.
