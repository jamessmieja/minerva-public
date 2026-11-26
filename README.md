# Minerva

**Chapter intelligence for ALPFA UT Austin.** Minerva replaces a patchwork of Google Sheets and Forms with one governed record of members, events, attendance and points, and turns it into dashboards, monthly board reports and analytics that officers can act on.

**Live site:** [minerva-murex.vercel.app](https://minerva-murex.vercel.app) · **Case study:** [minerva-murex.vercel.app/work.html](https://minerva-murex.vercel.app/work.html)

The app itself requires a chapter sign-in. All screenshots and sample data in this repository are invented; no real member information is included.

## What it does

- **One source of truth.** Sign-in sheets, Google Forms and CSV/Excel uploads are mapped, validated, matched to members and de-duplicated before anything is saved. Uncertain matches wait in a review queue for a person to decide.
- **Decision layer.** An executive summary, event pages with plain-English findings, member portfolios, an HOA points leaderboard, and monthly board reports generated automatically or on demand for any span up to a year.
- **Quantitative analysis.** Correlation and similarity between events, principal component analysis of member behaviour, Kaplan–Meier retention with confidence intervals, Lorenz curve and Gini coefficient for points concentration, and a Poisson attendance forecast backtested against a simple average. Every chart ends with a one-line "what it says".
- **Controls.** Six roles with permissions enforced on the server and in the database rules, an audit log of every change, point deductions that always carry a reason, and a member portal where everyone can see their own record.

## How it's built

| Layer | Technology |
| --- | --- |
| Pages | Static HTML, CSS and JavaScript modules (no framework) |
| Server | Vercel serverless functions (`api/`), one router for every route |
| Data | Cloud Firestore with security rules (`data-admin/firestore.rules`) |
| Sign-in | Firebase Authentication (Google) with role claims |
| Integrity | Firebase App Check (reCAPTCHA Enterprise), Content-Security-Policy, per-user rate limits |
| Automation | GitHub Actions: hourly spreadsheet sync and a weekly encrypted backup |

Key files:

- `data-admin/js/permissions.js`: the single definition of who can do what, mirrored by `firestore.rules`
- `data-admin/js/ingest.js`, `roster.js`: parsing, cleaning and member matching
- `api/_lib/api-handlers.mjs`: every server route
- `api/_lib/snapshot.mjs`: a cached copy of chapter data so each dashboard load costs a handful of database reads
- `api/_lib/reports.mjs`: monthly report builder
- `data-admin/js/live/analytics.js`: the statistics behind the Analytics page

## Running it

```bash
python3 -m http.server 4173        # from the repository root
cd data-admin && npm install
npm test                           # logic tests
npm run test:firebase              # API and security-rule tests against the Firebase emulators
```

The server routes need a Firebase service account and a few environment variables; see `data-admin/.env.example`. Spreadsheet IDs are configured through environment variables and are not included here.

## Author

Designed and developed by James Smieja, Director of Internal Relations, ALPFA UT Austin.

© 2026 James Smieja. All rights reserved.
