#!/usr/bin/env python3
"""Checks a Research Technologies feed and publishes it to the team calendar server.

The app reads the feed from a property on https://cal.weirdose.com/team/research/
(the same Radicale server the To-Do list syncs through), so every install with a
calendar login sees it, and nobody's PC has to do the research.

    python3 research/publish.py research/feed.json            # check + publish
    python3 research/publish.py research/feed.json --check    # check only
    python3 research/publish.py --show                        # print what's live

Login: CALDAV_USER / CALDAV_PASSWORD from the environment. In Claude's cloud
sessions the proxy adds the login for cal.weirdose.com, so neither is needed.
"""
import base64, html, json, os, re, sys, urllib.error, urllib.request
from datetime import date, timedelta

URL = os.environ.get("RESEARCH_URL", "https://cal.weirdose.com/team/research/")
NS = "https://weirdose.com/ns/autoscheduler"
SECTIONS = {"trending", "working", "hooks", "howto"}
PLATFORMS = {"tiktok", "instagram", "youtube", "facebook"}
MAX_ENTRIES = 60
# Entries leave the feed after 14 days (asked 13 Dec). Anyone who saved one keeps
# their own copy in the app, so dropping it here never takes it from them.
MAX_AGE_DAYS = 14


def drop_old(feed, today=None):
    """Removes entries added more than MAX_AGE_DAYS ago. Returns the ids it dropped."""
    cutoff = (today or date.today()) - timedelta(days=MAX_AGE_DAYS)
    keep, dropped = [], []
    for e in feed.get("entries") or []:
        try:
            old = date.fromisoformat(e.get("added", "")) < cutoff
        except (TypeError, ValueError):
            old = False  # check() reports the bad date
        (dropped if old else keep).append(e)
    feed["entries"] = keep
    return [e.get("id", "?") for e in dropped]


def check(feed):
    problems = []
    if feed.get("version") != 1:
        problems.append("version must be 1")
    if not isinstance(feed.get("updated"), str):
        problems.append("updated must be an ISO time")
    entries = feed.get("entries")
    if not isinstance(entries, list) or not entries:
        return problems + ["entries must be a non-empty list"]
    if len(entries) > MAX_ENTRIES:
        problems.append(f"keep at most {MAX_ENTRIES} entries (drop the oldest)")
    seen = set()
    for i, e in enumerate(entries):
        where = f"entry {i} ({e.get('id', '?')})"
        for k in ("id", "section", "title", "summary", "added"):
            if not isinstance(e.get(k), str) or not e[k].strip():
                problems.append(f"{where}: missing {k}")
        if e.get("id") in seen:
            problems.append(f"{where}: duplicate id")
        seen.add(e.get("id"))
        if e.get("section") not in SECTIONS:
            problems.append(f"{where}: section must be one of {sorted(SECTIONS)}")
        try:
            date.fromisoformat(e.get("added", ""))
        except ValueError:
            problems.append(f"{where}: added must be YYYY-MM-DD")
        if not set(e.get("platforms", [])) <= PLATFORMS:
            problems.append(f"{where}: platforms must be from {sorted(PLATFORMS)}")
        src = e.get("sources")
        if not isinstance(src, list) or not src:
            problems.append(f"{where}: needs at least one source")
        else:
            for s in src:
                if not str(s.get("url", "")).startswith("https://") or not s.get("title"):
                    problems.append(f"{where}: every source needs a title and an https:// url")
        if e.get("section") == "howto" and not e.get("steps"):
            problems.append(f"{where}: how-to entries need steps")
    return problems


def request(method, body=None, headers=None):
    req = urllib.request.Request(URL, data=body, method=method, headers=headers or {})
    # Cloudflare in front of the server turns away Python's default User-Agent (error 1010).
    req.add_header("User-Agent", "AutoScheduler-Research/1.0")
    user, pw = os.environ.get("CALDAV_USER"), os.environ.get("CALDAV_PASSWORD")
    if user and pw:
        req.add_header("Authorization", "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode())
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def ensure_collection():
    s, _ = request("PROPFIND", headers={"Depth": "0"})
    if s == 404:
        mk = ('<?xml version="1.0" encoding="utf-8"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">'
              '<D:set><D:prop><D:displayname>Research Technologies</D:displayname><C:supported-calendar-component-set>'
              '<C:comp name="VJOURNAL"/></C:supported-calendar-component-set></D:prop></D:set></C:mkcalendar>')
        s, t = request("MKCALENDAR", mk.encode(), {"Content-Type": "application/xml"})
        if not 200 <= s < 300:
            sys.exit(f"Couldn't create {URL} ({s}): {t[:300]}")


def show():
    body = f'<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:" xmlns:A="{NS}"><D:prop><A:research/></D:prop></D:propfind>'
    s, t = request("PROPFIND", body.encode(), {"Depth": "0", "Content-Type": "application/xml"})
    m = re.search(r":research>(.*?)</", t, re.S) or re.search(r"<research[^>]*>(.*?)</", t, re.S)
    return json.loads(html.unescape(m.group(1))) if s < 300 and m and m.group(1).strip() else None


def publish(feed):
    ensure_collection()
    data = html.escape(json.dumps(feed, ensure_ascii=False, separators=(",", ":")), quote=False)
    body = (f'<?xml version="1.0" encoding="utf-8"?><D:propertyupdate xmlns:D="DAV:" xmlns:A="{NS}">'
            f'<D:set><D:prop><A:research>{data}</A:research></D:prop></D:set></D:propertyupdate>')
    s, t = request("PROPPATCH", body.encode("utf-8"), {"Content-Type": "application/xml; charset=utf-8"})
    if not (200 <= s < 300 and (s != 207 or " 200 " in t)):
        sys.exit(f"Publish failed ({s}): {t[:300]}")
    live = show()
    if not live or live.get("updated") != feed["updated"]:
        sys.exit("Published, but reading it back didn't match")


if __name__ == "__main__":
    args = sys.argv[1:]
    if args == ["--show"]:
        print(json.dumps(show(), indent=2, ensure_ascii=False))
        sys.exit()
    if not args:
        sys.exit(__doc__)
    feed = json.load(open(args[0], encoding="utf-8"))
    dropped = drop_old(feed)
    if dropped:
        print(f"Dropped {len(dropped)} entries older than {MAX_AGE_DAYS} days: {', '.join(dropped)}")
    problems = check(feed)
    if problems:
        sys.exit("Feed problems:\n- " + "\n- ".join(problems))
    if "--check" in args:
        print(f"OK: {len(feed['entries'])} entries")
        sys.exit()
    publish(feed)
    print(f"Published {len(feed['entries'])} entries to {URL}")
