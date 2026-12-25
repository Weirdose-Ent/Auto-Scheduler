# Legal: what applies to Daily Dose and what's done

Researched 14 Dec 2026. Weirdose is a UK limited company. Not legal advice: get a
solicitor to look over the drafts before the first client group.

## Laws and rules that apply

- **UK GDPR and the Data Protection Act 2018**, as changed by the **Data (Use and
  Access) Act 2025** (most of it in force since 5 Feb 2026).
- **Data protection complaints** (DUAA, in force since 19 June 2026): you must give
  people a way to complain to you, acknowledge within 30 days, look into it without
  undue delay and tell them the outcome. Covered in the Privacy Policy draft.
- **ICO data protection fee:** Leon's self-assessment says no fee is due. Redo the
  ICO self-assessment if what you do changes (for example, once you manage client
  accounts as a business service).
- **Client work (UK GDPR Article 28):** when a group is a client's brand, you handle
  its data for the client, so each client needs written processing terms:
  `client-data-agreement.md`.
- **PECR (cookies):** the phone site only uses Cloudflare Access's sign-in cookie,
  which is strictly necessary, so no cookie banner is needed. The app has no
  tracking.
- **Platform rules:** YouTube API Services Terms and Developer Policies, Google API
  Services User Data Policy (Limited Use), TikTok Developer Terms, Meta Platform
  Terms. Their privacy-policy requirements are in the Privacy Policy draft; the
  audit work is in its own thread.
- **Advertising (CAP Code / ASA):** paid partnerships must be labelled. Mentioned
  in the Terms.

## Drafts in this folder

| File | Goes where |
| --- | --- |
| `privacy-policy.md` | weirdose.co.uk/privacy-policy/, **section 9 only** |
| `terms.md` | weirdose.co.uk/terms/, **section 6 only** |
| `client-data-agreement.md` | A schedule in each client agreement |

## Leon's to-do list

1. The Privacy Policy and Terms are public (checked 25 Dec 2026). The home page is still
   the maintenance page: TikTok checks that Privacy **and** Terms are linked there without
   opening a menu, so open it before applying.
2. `POLICY_VERSION` in `src-tauri/src/policy.rs` matches the date on the pages, so everyone
   re-reads them after the next release. When the pages change, bump it again.
3. Keep a short **record of processing** (what data, why, where, how long): the
   lists in section 9 of the Privacy Policy are a good start; save it with your business records.
4. Before the first client group: sign processing terms with the client, give the
   group its own Postiz workspace, add its section to the Radicale rights file and
   its people's phone site emails (see `../SECURITY.md`).
5. Keep what the policy promises. When an account is disconnected: remove Daily Dose's
   access on the platform too, delete its keys from Postiz within 7 days, and delete its
   uploaded media from R2 and its saved statistics within 30 days (7 if they ask).
   Daily Dose doesn't delete the media or Postiz's keys itself, so this is done by hand.
6. When someone leaves, follow the leaver steps in `../SECURITY.md`.
7. Breaches: report to the ICO within 72 hours if they're likely to affect people.

## The app's consent screen

The first-run screen records each person's name, the policy version and the time
they accepted. Because team members are staff and freelancers, the app doesn't
rely on "consent" to use their data (the ICO says consent from staff is rarely
freely given). The tick box therefore says people have **read** the Privacy
Policy and **agree to the Terms**.
