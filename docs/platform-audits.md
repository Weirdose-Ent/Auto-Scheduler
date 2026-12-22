# YouTube and TikTok: what their reviews need

Checked against the official pages on 14 Dec 2026. Platform rules change, so check
the linked pages again before submitting anything.

Daily Dose never talks to YouTube or TikTok itself. Postiz (on Leon's PC) holds
the sign-ins and makes the calls with **our own** Google Cloud project and TikTok
developer app. Those are what Google and TikTok review, so the rules below cover
Postiz's setup and the screens people use to post (Daily Dose's New post).

## YouTube

### Do we need the YouTube audit?

Probably not. Since 2 Nov 2026 uploads from unaudited projects are **no longer
forced to private** ([revision history](https://developers.google.com/youtube/v3/revision_history)).
The default quota is 100 uploads a day per project plus 10,000 units for other
calls ([Quota and Compliance Audits](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits)).
The audit (the "YouTube API Services – Audit and Quota Extension Form") is only
needed to raise quota. The [Developer Policies](https://developers.google.com/youtube/terms/developer-policies)
still apply in full, and YouTube can audit any project at any time (III.H).

### Google sign-in screen (OAuth) is the real hurdle

Postiz asks for sensitive scopes (`youtube`, `youtube.force-ssl`,
`youtube.readonly`, `youtube.upload`, `youtubepartner`, `yt-analytics.readonly`).

| Setup | What happens |
| --- | --- |
| External, **Testing** | Refresh tokens expire after **7 days** ([OAuth 2.0](https://developers.google.com/identity/protocols/oauth2)): reconnect every week. Max 100 test users. |
| External, **In production, not verified** | Under 100 users is allowed ("Limited Audience"); each person clicks through an "unverified app" warning once ([When verification is not needed](https://support.google.com/cloud/answer/13464323)). No weekly expiry. **Recommended for the team.** |
| In production, **verified** | Needs a homepage and privacy policy on a domain we verify in Search Console, a scope-by-scope justification and an unlisted demo video showing the consent screen and each scope in use ([Sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)). Up to ~10 days. Only needed past 100 users. |

### Developer Policies, and where Daily Dose stands

| Rule (section) | Status |
| --- | --- |
| Privacy policy says we use YouTube API Services, links Google's privacy policy and the revoke page, explains data use (III.A) | Written: section 9 of the website's Privacy Policy (`docs/legal/privacy-policy.md`). Must be public. |
| Link the YouTube Terms and say using the app means agreeing (III.A) | Settings → Connected platforms, and the line above the Schedule button. Section 6.2 of the website's Terms. |
| Easy way to revoke access, explained (III.E.4) | Settings → Connected platforms links Google's permissions page. |
| Delete stored data on request within 7 days; say it doesn't delete anything on YouTube (III.E.4.g) | "Delete saved YouTube data" button (deletes at once). |
| Delete within 30 days after access is revoked through Google | Account removed from Postiz: deleted at next refresh. Account left "needs reconnecting" for 25 days: deleted. |
| Data API numbers (per-video views etc.) kept no more than 30 days unless refreshed (III.E.4) | Per-video YouTube numbers older than 30 days are deleted at each refresh. Channel numbers come from the Analytics API, which may be kept while access is re-checked every 30 days (the existing 30-day sign-in reminder). |
| Identify the channel each action affects; express consent before each upload; don't change visibility without being told (III.C, III.E.3) | New post shows "Uploads to <channel>", visibility is chosen in the form, and nothing goes until Schedule is pressed. |
| Request only the scopes you use (III.D.2) | **Gap:** Postiz hard-codes broad scopes (`youtube`, `youtubepartner`). Fine for Limited Audience; for verification we'd justify them or patch Postiz. |
| Programmatically revoke the token when someone revokes inside the app (III.E.4) | **Gap:** tokens live in Postiz; removing a channel there doesn't call Google's revoke. Our app sends people to Google's page instead, which revokes directly. |
| One API project for this app; never share or publish the client secret (III.D.1) | Keep the secret only in Postiz's `.env` on Leon's PC. |
| Identify YouTube as the source of YouTube data (III.F.2) | Analytics labels each account with its platform. |

## TikTok

### Two separate reviews

1. **App review** (needed for any real use). Every scope must be approved. Postiz
   asks for `user.info.basic`, `user.info.profile`, `user.info.stats`,
   `video.list`, `video.upload` and `video.publish`, and refuses the connection if
   any is missing, so we must apply for all six and show each in the demo video
   ([App Review Guidelines](https://developers.tiktok.com/docs/en/app-review-guidelines)).
2. **Direct Post audit** (only for posting straight to a profile). Unaudited
   apps can only post as "Only me", for at most 5 users a day
   ([Content Sharing Guidelines](https://developers.tiktok.com/docs/en/content-sharing-guidelines)).
   Inbox drafts (our team default) don't need this audit; TikTok allows at most 5
   waiting drafts per account in 24 hours ([Upload](https://developers.tiktok.com/docs/en/content-posting-api-reference-upload-video)).

### App review checklist

- A real, public website (not a landing or login page) with the Privacy Policy and
  Terms linked **without opening a menu**, and their URLs verified in the TikTok
  developer portal.
- App name "Daily Dose" (must not mention TikTok) and a clear icon of our own.
- A description of what the app does and a justification for each scope.
- A demo video (up to 5, 50 MB each) of the whole flow, recorded in a TikTok
  sandbox on the developer portal if the app has never been approved.
- **Risk:** TikTok says "Apps must not be for private or personal use" and apps
  "still in development or testing will not be approved". Daily Dose is a team
  tool, so TikTok may refuse it. See the question in the PR.

### Direct Post screen (TikTok's UX rules), as built in New post

- Shows the account being posted to.
- "Who can view this video" has **no default**; Schedule stays disabled until it's chosen.
- Allow comments / Duet / Stitch all start **off**.
- "Disclose commercial content" switch starts off. When on, "Your brand" and/or
  "Branded content" must be ticked, with TikTok's exact wording: "Your video will
  be labeled as 'Promotional content'" or "'Paid partnership'". Branded content
  can't be "Only me": that option is disabled, and ticking it while "Only me" is
  picked switches to Everyone and says so.
- "By posting, you agree to TikTok's Music Usage Confirmation" (plus "Branded
  Content Policy" when branded content is ticked) above the Schedule button, with links.
- A preview of the video, no watermark added, caption fully editable.
- Says TikTok may take a few minutes to process; status shows on the Schedule.

**Gap:** TikTok also wants the creator info fetched when the screen opens (the
allowed "who can view" options, interactions the creator turned off, the maximum
video length, and "can't post right now"). Postiz keeps the TikTok sign-in and
doesn't expose that call to other apps, so Daily Dose shows all four options and
Postiz checks the rest when it posts. Before a Direct Post audit, either record
the demo in Postiz's own web screen or add a small Postiz change that returns the
creator info.

### Other TikTok rules

- Videos go up from the file (`FILE_UPLOAD`), so no URL check is needed. Photo
  posts use `PULL_FROM_URL`, which needs `media.weirdose.com` verified in the
  TikTok portal.
- Keep the client secret only in Postiz's `.env`; never in this repo.
- In inbox mode TikTok ignores the caption, privacy and labels for videos; the
  owner sets them in TikTok. The New post screen says so.

## Only Leon can do these

- Make the finished Privacy Policy and Terms public on the website (maintenance page
  off), both linked from the home page without a menu.
- Google Cloud: one project for Daily Dose; OAuth consent screen External, set to
  **In production**; add the privacy policy and homepage links; put the client ID
  and secret into Postiz's `.env`; connect each YouTube channel in Postiz.
- TikTok developer portal: create the app, add Login Kit and Content Posting
  API, apply for the six scopes, verify the website/policy URLs (and
  `media.weirdose.com` for photos), record the demo in a sandbox, submit.
- Decided 14 Dec: apply for app review with **inbox drafts only**. The Direct
  Post screen stays in the app (off by default) for a possible audit later, which
  would first need the Postiz creator-info change.
