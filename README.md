# ReportForge Studio

A browser-based, local-first reporting MVP by **TechValorPK**. This repository contains a working client-side report editor and its project landing page.

## What is implemented

- Create, edit, duplicate, select, and delete report drafts.
- Add and edit report metadata: title, client, brand, reporting period, and author.
- Add KPI rows with metric name, value, comparison/change, and notes.
- Import metrics from CSV and export the current metrics as CSV.
- Build a live report preview with KPI cards, numeric bars, a metric table, summary, and recommendations.
- Draft a basic performance note from the positive/negative direction of entered change values. This is deterministic text logic, not AI, and it does not infer causation.
- Save report drafts in the current browser's local storage.
- Export and import JSON backups of report collections.
- Print a report or use the browser's **Save as PDF** destination.
- Responsive layout for desktop and mobile.

## What is not implemented

ReportForge is an early-stage browser MVP, not a finished commercial or hosted reporting platform. It does not currently include:

- Direct Google Analytics, Google Ads, Meta Ads, TikTok, YouTube, or Looker Studio API integrations.
- OAuth, API credential management, automatic data collection, or scheduled imports.
- A backend, server-side database, user accounts, cloud sync, team permissions, or client portal.
- Email delivery, client notifications, read receipts, or automatic scheduled report sending.
- AI model integration, automated business recommendations, or predictive analytics.
- Native Windows/macOS/Linux desktop installers.

The marketing page intentionally avoids invented customers, testimonials, benchmarks, pricing, downloads, and integration claims. Potential integrations are labelled as not connected.

## Run locally

You can open app.html directly in a modern browser. For a consistent local origin and browser storage behaviour, run a local static server from the repository root:

### Windows PowerShell

~~~powershell
py -m http.server 8000
~~~

### Linux / macOS

~~~bash
python3 -m http.server 8000
~~~

Then open:

- Landing page: http://127.0.0.1:8000/
- Report builder: http://127.0.0.1:8000/app.html

No package installation or frontend build step is required. The editor JavaScript is in assets/reportforge.js.

## CSV format

CSV import requires a header row with metric (or label / name) and value. change and notes are optional.

~~~csv
metric,value,change,notes
Website sessions,"24,860",+12%,Organic and referral traffic
Conversion rate,3.8%,+0.4 pp,Form submissions divided by sessions
Qualified leads,412,-3%,CRM export
~~~

CSV fields may be quoted; commas, line breaks, and escaped quotation marks in quoted fields are supported. The import limit is 2 MB and each report can hold up to 500 metrics.

## Draft storage, backups, and privacy

- Drafts are stored in localStorage in the browser profile currently in use.
- Data does not synchronise between devices or browsers.
- Browser local storage is not an encrypted client-data vault.
- Use synthetic or non-sensitive data. Do not place regulated, confidential, or sensitive client information in this prototype.
- Export JSON backups regularly. Clearing browser storage or using a different browser profile can remove access to local drafts.
- Anyone who can use the same unlocked browser profile may be able to access its saved drafts.

## Print and PDF

Choose **Print / PDF** in the editor. The browser's print dialog opens; choose **Save as PDF** to create a PDF. Print layout depends on the browser and its print settings. Review pagination and output before sharing.

## Tests

The repository uses Node.js built-in test runner; there are no third-party test dependencies.

~~~bash
node --check assets/reportforge.js
node --test
~~~

GitHub Actions runs these checks on pushes and pull requests.

## Project status

This is an independent development project and portfolio item maintained under TechValorPK. It is not currently offered as a paid service or commercial SaaS product. No customer deployments or production service guarantees are claimed.

## Repository

- Source: https://github.com/xai-bjr/ReportForge-Complete-Enterprise-Landing-Page
- Live project page: https://xai-bjr.github.io/ReportForge-Complete-Enterprise-Landing-Page/
- GitHub profile: https://github.com/xai-bjr
- Contact: bjr.xai@gmail.com

## License

MIT. See LICENSE.
