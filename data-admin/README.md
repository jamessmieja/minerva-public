# Minerva · Data Admin and Member Portal (prototype)

Working front end and Firebase back end for Workstream 2: attendance imports, Google Sheets/Forms sync, officer review,
the member directory and the member portal. It runs on **synthetic sample data stored in your
browser**. Supabase isn't connected yet. Everything that touches data goes through one adapter
(`js/store.js`), and that adapter is what gets swapped for Supabase.

> **What's real and what's simulated**
> - Real and tested: parsing, cleanup, matching, duplicate prevention, the role checks in the
>   adapter, and the Google Sheets connector code (`api/_lib/google-sheets.mjs`, tested against a
>   mocked Google API).
> - Simulated: the database (browser storage), sign-in (a "Sample sign-in" switcher), and Google
>   itself (a fake spreadsheet in browser storage).
> - Proposed, not applied: the Supabase schema and access policies in `supabase/proposed/`.

## Run it

```bash
python3 -m http.server 4173   # from the repository root
```

- Officer tools: http://localhost:4173/data-admin/import.html
- Member portal: http://localhost:4173/data-admin/portal.html

Use **Sample sign-in** in the sidebar to switch between the officer (James Smieja) and the sample
members (Maria Garcia, Sofia Lopez, Andrés Peña). **Reset sample data** on Import history
restores the starting state.

## Tests

```bash
cd data-admin && node --test "tests/*.test.mjs"
```

There are 44 tests using Node's built-in runner, so nothing needs installing. Each test gets its
own in-memory database, and none touch real data or the network. Coverage:

| File | What it covers |
|---|---|
| `ingest.test.mjs` | Inconsistent headers, malformed dates, missing identity fields, ambiguous and fuzzy names, conflicting identifiers, verified aliases, stable fingerprints |
| `imports.test.mjs` | Clean import, re-import, two imports at once, partial failure and retry, failed run not moving last sync, fix-and-retry of a single row, error reports |
| `review.test.mjs` | Confirm a match (credits once and remembers the email), confirm for someone already credited, alias conflicts, leave unresolved, dismiss, directory add/edit/duplicate checks, members blocked |
| `corrections.test.mjs` | Submitting never credits, validation, approval credits once, approval when attendance already exists, reject needs a note, members can't decide or see others' requests |
| `access.test.mjs` | Every officer function refuses members; members see only their own attendance, points and requests |
| `sync.test.mjs` | First sync, no-change re-sync, new/edited/deleted responses, two syncs at once, sync racing an upload, Google errors and recovery, connect validation |
| `google-sheets.test.mjs` | Service-account sign-in (JWT signature verified), token reuse, sheet-name escaping, worksheet listing, error messages, reading config from environment variables |

## Officer workflows (`import.html`)

| Tab | What officers can do |
|---|---|
| **New import** | Upload CSV/Excel → map columns → preview → confirm (Part 1) |
| **Google sources** | Connect a Google Sheet or a Form's linked response sheet, then **Sync now**. Each source shows its status, last success, last attempt, rows seen, last error and what changed |
| **Import history** | Every upload, sync and retry with counts. Open a run to see failed rows, **Fix & retry** a single row with corrected values, or download an error report (.csv) |
| **Review queue** | Each held submission shows what was submitted, the cleaned-up values, likely members, a directory search, and side-by-side evidence (name similarity, email, phone, year, paid). Officers can **confirm a member**, **leave it unresolved** with a note, or **dismiss** it. Confirming can remember the submitted email/phone so the next import matches automatically |
| **Corrections** | Approve (choosing the event if the member picked "not listed") or reject (a note is required). Approval goes through the same duplicate-safe credit as imports |
| **Members** | Search, add and edit paid members with no code change: name, emails, phone, EID, year, major, dues, paid flag, notes. Duplicate emails, phones and EIDs are rejected. Each record shows which identifiers officers verified, and edits are logged |

## Member portal (`portal.html`)

A signed-in member sees **only their own** verified attendance, HOA points total and requests.
They can ask for a correction (event or "not listed", approximate date, explanation). A request
is stored separately and **never awards points** until an officer approves it. Members can see
the decision and the officer's note.

## Google Sheets and Forms setup (for the real server)

1. In Google Cloud, create a project, enable the **Google Sheets API**, and create a **service account**. Create a JSON key for it.
2. Put the account's email and private key in server environment variables (see `.env.example`):
   `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`. Never commit them, and never give them a `NEXT_PUBLIC_` prefix.
3. **Google Forms:** in the form, open Responses → **Link to Sheets**. Connect that spreadsheet's "Form Responses 1" worksheet.
4. Share each spreadsheet with the service account email as **Viewer**. Access is read-only (`spreadsheets.readonly`).
5. `api/_lib/google-sheets.mjs` → `GoogleSheetsClient.fromEnv(process.env)` gives `getSpreadsheet` and `getValues`, the same interface the sample client uses. Call it from a server route; for scheduled syncs, protect that route with `CRON_SECRET`.

## How a sync behaves

- **Incremental:** a source remembers the fingerprints of rows it has already handled. A sync imports only rows that are new or whose content changed, and counts the rest as unchanged.
- **Edited responses:** a Form timestamp identifies a response, so an edit is recognised and re-checked like a new row. If that person is already credited, nothing changes. If the edit points at someone else, they're credited and the earlier credit stays; the run lists edited row numbers so an officer can follow up.
- **Deleted responses:** a deletion never removes attendance or points. It's counted on the run for an officer to follow up.
- **Concurrent syncs:** a second sync of the same source is turned away while one is running (in Postgres, `pg_try_advisory_xact_lock`). If two writes still race, the database constraints stop duplicates.
- **Failures:** a failed sync is logged in history. The source shows the error, and its last successful sync and position don't move, so the next sync re-checks those rows and skips any already saved.

## Duplicate prevention (every path)

All credit goes through one function (`_credit` here, `credit_attendance()` in the proposed SQL):
- one attendance per member per event: `unique (member_id, event_id)`
- one points award per member, event and reason: `unique (member_id, event_id, reason)`
- one write per source record: the `source_fingerprints` primary key

Uploads, syncs, row retries, review confirmations and approved corrections all use it, so repeating
any of them can't double-credit. The tests check this for repeated imports, concurrent imports and
syncs, a sync racing an upload, retries, and approvals of already-credited events.

## Security model

- **In this prototype:** each store method checks the signed-in role the way a server route would (`AccessError`). Members only get copies of their own records.
- **Proposed for Supabase** (`supabase/proposed/0002_workstream2_ingestion.sql`, not yet run anywhere):
  - Row-level security is on for every table.
  - Members can read only their own member row, attendance, points and correction requests, and can insert only a *pending* request for themselves.
  - Attendance and points have **no client write policies**; only the server's `credit_attendance()` (service role) writes them.
  - Officers read pipeline tables. Imports, syncs and decisions run in server routes that hold the service-role key and Google credentials.
- Secrets live only in server environment variables. `.gitignore` excludes `.env*`, `*.pem` and service-account JSON files.

## Firebase (chosen backend)

Supabase was replaced by **Firebase**: Firebase Auth for Google sign-in and Firestore for data.
`supabase/proposed/` is kept only for reference.

### Data model and duplicate prevention

Firestore has no unique constraints, so uniqueness comes from document IDs. Writes use
`tx.create()` inside transactions, which fails if a document already exists.

| Collection | Document ID | Guarantees |
|---|---|---|
| `members` | auto | the directory (no demographic fields) |
| `memberKeys` | `eid:…` · `email:…` · `phone:…` | one identifier maps to one member |
| `events`, `categories` | event / category id | points come from the category |
| `attendance` | `{memberId}_{eventId}` | one credit per member per event |
| `points` | `{memberId}_{eventId}_attendance` | one award per event |
| `fingerprints` | row fingerprint | a source row is written once |
| `corrections` | `{memberId}__{eventId}` (or `__other__…`) | one request per member per event |
| `reviewItems`, `importRuns`, `sources`, `decisions`, `audit` | auto / fingerprint | pipeline records |

### Who can do what (six roles)

`js/permissions.js` is the single list of roles and permissions. The server routes and the
pages read it; `firestore.rules` mirrors it (rules can't import code), and the tests check
every role against both. A person can hold several roles and gets everything each allows.
No roles = a general member.

| Permission | Executive | Analytics & Reporting | Internal Relations | Finance | Committee Chair | Member |
|---|---|---|---|---|---|---|
| Own attendance, points, correction requests | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Dashboards (chapter totals, names, leaderboards) | ✓ | ✓ | ✓ | ✓ | ✓ | – |
| Contact details (emails, EIDs, phones, full directory) | ✓ | ✓ | ✓ | – | – | – |
| Imports, roster sync and upload, review queue | – | – | ✓ | – | – | – |
| Create events and point categories | ✓ | ✓ | ✓ | – | – | – |
| Approve or reject correction requests | ✓ | ✓ | ✓ | – | – | – |
| Financial records (`finances/`, none stored yet) | ✓ | – | – | ✓ | – | – |
| Give and remove roles; read the audit log | ✓ | – | – | – | – | – |

- **Roles** live in the Firebase Auth custom claim `roles` (plus `memberId`). Only the server
  sets them: an Executive uses **Roles** in the officer console (`/api/set-roles`). Removing a
  role also revokes the person's sessions, so the server stops honouring it at once.
- **Dashboards** load through `/api/dashboard-data`, which leaves out contact fields unless the
  caller has the contact-details permission, so Finance and Committee Chairs never receive them.
- **Accounts from before roles existed** (`role: 'officer'`) are treated as Executive + Internal
  Relations, and their next sign-in rewrites the claim. Emails in `BOOTSTRAP_OFFICER_EMAILS`
  always get those two roles, so the chapter can't lock itself out.
- **Members** can read only their own member record, attendance, points and corrections. The only
  thing they can create is their own *pending* correction request.
- **Browsers** never write attendance, points, members, roles or decisions. Those go through
  `api/_lib/firebase-store.mjs` (the Admin SDK), which checks the permission on every call.
- After a Google sign-in, `linkLogin()` links the account to a member **only on an exact,
  non-shared email match**.
- **Committee Chairs** see chapter-wide dashboards for now. Committee-specific views need
  committees in the database first.

### HOA spreadsheet sync (hourly)

Minerva reads every tab of the HOA Audit spreadsheet (`HOA_SPREADSHEET_ID`, default the 26-27 audit)
once an hour and whenever Internal Relations presses **Sync now** in the console.

- **New tab** → shown under *New tabs to confirm* with a suggested event name, date (first
  sign-in) and points category (from the tab title: "GM 4" → GMs, "Finance Bootcamp #2" →
  Workshops …). Nothing is credited until IR confirms it once. **Ignore** hides a tab for good
  (restorable).
- **Confirmed tab** → each sync imports only new sign-ins through the same duplicate-safe path as
  uploads. Tabs whose contents haven't changed are skipped by hash, so a quiet hour costs a few
  dozen Firestore reads (the free plan allows 50,000 a day).
- **Name-only lists** (WOA, PMP #1, IM Games; one list per column) never credit on their own: each
  name goes to the **review queue** with its likely member. "Missing – Name" entries are skipped.
- **Cross-check:** after an import Minerva compares its point totals with the `HOA Fall 26` tab's
  TOTAL column and lists the differences in the console.
- Not events: the roster tab (`ROSTER_WORKSHEET`) and the HOA tab (`HOA_WORKSHEET`).
- **Schedule:** `.github/workflows/hourly-sync.yml` calls `/api/cron-sync` every hour with
  `Authorization: Bearer $CRON_SECRET`. Set the same `CRON_SECRET` (32+ random characters) in Vercel
  (Environment Variables, Production) and in GitHub (repo Settings → Secrets and variables → Actions).
  Logic: `js/sheet-tabs.js` (reading tabs) and `api/_lib/sheet-sync.mjs` (the sync).

All server routes run from one Vercel function, `api/[name].js` (`/api/set-roles` → `setRoles`).

### Tests

```bash
npm test                # 67 logic tests (role matrix, spreadsheet tabs), no emulator needed
npm run test:firebase   # 35 tests: security rules per role, server store, /api routes, spreadsheet sync (local emulators)
```

The emulator uses the offline-only project id `demo-minerva`, so it can't reach a real project.
It needs Java 11+ (Temurin 25 is installed).

### Setup still to do (needs your Google account)

1. Firebase console → **Add project**.
2. **Authentication** → enable **Google**.
3. **Firestore** → create a database (production mode).
4. Deploy the rules: `npx firebase use <project-id>`, then `npx firebase deploy --only firestore:rules,firestore:indexes`.
5. **Project settings → Service accounts** → generate a key. Put it in server environment variables only (see `.env.example`), never in git.
6. Share the HOA Audit spreadsheet with that service account's email as **Viewer**.
7. Choose where the server code runs:
   - Next.js API routes (e.g. Vercel), which works on Firebase's free Spark plan, or
   - Cloud Functions, which needs the pay-as-you-go Blaze plan.

## Live site on Vercel

| Path | What it is |
|---|---|
| `/index.html` | homepage ("Enter Minerva") |
| `/data-admin/member.html` | **live** member portal (Google sign-in, own attendance, points, correction requests) |
| `/data-admin/console.html` | **live** officer console: each section shows only for roles that can use it (roster sync, events, corrections, roles) |
| `/data-admin/import.html`, `portal.html` | sample-data demo of the full officer workflow |
| `/api/*` | server routes (Vercel functions) in `../api/`, logic in `api/_lib/api-handlers.mjs` |

Each `/api` route checks the Firebase sign-in (including revoked tokens) and the role.
Only the server holds the private key. `.vercelignore` keeps tests, unrelated files and local
config out of the deployment.

**Why `firebase-admin` 13 (not 14):** Vercel's Node runtime can't `require()` ES-module-only
packages. `firebase-admin` 14 depends on one (`jose` 6), so the root `package.json` uses 13.10
and pins a patched `uuid`. `npm run test:firebase` runs with
`--no-experimental-require-module` to catch this locally. Server code lives in `../api/_lib/`,
which Vercel never serves as files.

**Live address:** https://minerva-murex.vercel.app

**One-time setup:**
1. Enable the **Google Sheets API** for the `minera-alpfa` Google Cloud project.
2. In the Firebase console, open **Project settings → Service accounts → Generate new private key**.
   Keep the JSON file outside this folder.
3. Share the HOA Audit spreadsheet (Viewer) with the key's `client_email`.
4. In Vercel, import the project, then add the variables from `.env.example` under
   **Settings → Environment Variables** (paste the private key there, nowhere else).
5. Deploy. Then add the Vercel domain under **Firebase → Authentication → Settings → Authorized domains**.
6. Sign in at `/data-admin/console.html` with an email listed in `BOOTSTRAP_OFFICER_EMAILS`.
   You can load the roster either way:
   - **Sync roster now** reads the tab from Google. This needs steps 1 and 3.
   - **Upload roster file** takes a `.csv` or `.xlsx` export of the tab. It strips demographic
     columns in the browser, shows a preview (nothing saved), then **Apply roster** saves it.
   Then **Create categories** → **Sync roster now** → add events.

**Tests:**
```bash
npm test                # 67 logic tests
npm run test:firebase   # 35 emulator tests: rules per role, server store, /api routes, spreadsheet sync (Vercel-style strict module loading)
```

## Real spreadsheet notes (HOA Audit 26-'27)

- **Roster tab** "DATA ALPFA Audit 26-27" syncs the paid-member directory (`js/roster.js`):
  - Members are matched by UT EID, then by email. Never by name.
  - Both email columns are kept.
  - Gender, Heritage/Ethnicity, First Gen? and In/State? are **not imported**.
  - Members who disappear from the tab are flagged, never deleted.
- **Event tabs** (GM #1 w/ KPMG, Study Hours #1, …) each work like a sign-in source. Some have no
  email column; EID alone is enough.
- **Points** follow the "HOA Fall 26" categories (GMs 10, Workshops 15, Study Hours 5, …).
  Fundraising is per shift, so each shift is its own event.
- **Matching quirks handled:**
  - "Freshmen" is read as a class year.
  - EIDs are mixed case.
  - Placeholder EIDs like `0` are ignored.
  - `@eid.utexas.edu` / `@my.utexas.edu` addresses count as EID evidence.
  - Shared club inboxes (`alpfa.…@gmail.com`) never identify a person; the pattern is configurable.
- Tests use the real **column names** only. No real member data is stored in this project.

## Known limitations

- No real database, sign-in or Google connection: data lives in this browser only, and the sign-in switcher is sample-only.
- The browser pages still run on sample data. They aren't wired to Firebase yet; that needs the project from the setup steps above.
- There's no live server yet, so there's no Apps Script push or scheduled sync. The Firestore store and Google connector are tested against the emulator and a mocked API.
- There's no Next.js app, so there are no type checks, lint or production build to run. The JS files were syntax-checked, and every screen was driven end to end in headless Chrome at desktop and phone widths with no console errors.
- Syncs are manual (**Sync now**). Scheduled syncs need a server cron job.
- A plain Google Sheet without timestamps can't tell an edit from a new row. Both are processed safely, but the change counts are less precise.
- Approving an "it's not listed" request requires picking an existing event; officers can't create events here yet.
- The member portal isn't connected to the existing member portal; there isn't one in this repo to integrate with.
