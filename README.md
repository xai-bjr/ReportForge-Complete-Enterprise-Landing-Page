# ReportForge — Workspace Reporting Platform

[![Checks](https://github.com/xai-bjr/ReportForge-Complete-Enterprise-Landing-Page/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xai-bjr/ReportForge-Complete-Enterprise-Landing-Page/actions/workflows/ci.yml) · [Static preview](https://xai-bjr.github.io/ReportForge-Complete-Enterprise-Landing-Page/) · [Browser editor](https://xai-bjr.github.io/ReportForge-Complete-Enterprise-Landing-Page/app.html) · [MIT License](LICENSE)

ReportForge is an independent reporting product project by **TechValorPK**. The repository contains a browser report editor, client-facing read-only report page, and a Flask workspace backend. The backend adds persistent accounts, workspace-level data isolation, client records, report storage, role permissions, and audit history.

**Preview limitation:** the GitHub Pages links serve the static browser preview. They do not host the Flask workspace backend. Follow the local/Docker setup below to evaluate backend accounts, workspace isolation and persistent report storage.

## Implemented capabilities

### Report workspace
- Create, edit, duplicate, select, and delete reports.
- Add report metadata: client, brand, reporting period, author, summary, and recommendations.
- Add KPI rows with metric name, value, comparison/change, and notes.
- Import metrics from CSV and export metric data as CSV.
- Build a live report preview with KPI cards, numeric bars, a metric table, summary, and recommendations.
- Draft a deterministic performance note from entered change values. This is not an AI integration and does not infer business causation.
- Print a report or use the browser's **Save as PDF** destination.
- Export and import JSON report backups.
- Administrator workspace backup/restore for client records, reports, and report metrics. Restore is additive and checks client references before committing.

### Workspace backend
- Email/password registration and sign-in with Werkzeug password hashing.
- Isolated workspace data for each account/workspace.
- Workspace roles: administrator, editor, and viewer, with account password changes and session invalidation after credential updates.
- Client records with create, edit, archive/restore, and administrator-only permanent deletion; reports keep their history if a client record is deleted.
- Report storage with metric persistence, client association, draft/published status, and PDF output.
- Workspace member listing, adding already-registered users, role changes, and removal.
- Workspace audit history for account, client, report, member, and share-link actions.
- Expiring, revocable, read-only client report links. Only published reports can be shared; random tokens are stored as SHA-256 hashes, placed in URL fragments rather than request URLs, and sent to the public API in a request header. Links are not returned again in the share list and are revoked when a report is moved back to draft.
- CSRF token checks for state-changing requests.
- Login throttling: five failed attempts per email/IP in a 15-minute window.
- Eight-hour session lifetime, HTTP-only and SameSite cookies; Secure cookies are enforced in production.
- Request-size limits, SQLite foreign keys, parameterised queries, and security response headers.
- Non-root container image and persistent Docker Compose volume.

### Browser/local mode
When opened from GitHub Pages, the editor detects that no backend is present and falls back to browser-local drafts. Local mode does not provide multi-user access or server-side storage.

## Run the backend locally

Requires Python 3.10+.

### Windows PowerShell

~~~powershell
py -3 -m venv .venv
.\\.venv\\Scripts\\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements-dev.txt
$env:REPORTFORGE_ENV = "development"
$env:REPORTFORGE_DATABASE = "$PWD\\instance\\reportforge.sqlite3"
$env:REPORTFORGE_SECRET_KEY = (py -c "import secrets; print(secrets.token_urlsafe(48))")
py server.py
~~~

### Linux / macOS

~~~bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements-dev.txt
export REPORTFORGE_ENV=development
export REPORTFORGE_DATABASE="$PWD/instance/reportforge.sqlite3"
export REPORTFORGE_SECRET_KEY="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
python server.py
~~~

Open the landing page at http://127.0.0.1:8000/ and the report workspace at http://127.0.0.1:8000/app.html. The health endpoint is http://127.0.0.1:8000/health.

The first user who registers creates a workspace and receives the administrator role. Workspace self-registration is currently enabled. Do not expose an unreviewed deployment publicly while unrestricted registration is enabled.

## Docker deployment

The Compose configuration binds to 127.0.0.1:8000, persists the SQLite database in a named volume, runs the container as a non-root user, uses a read-only root filesystem, drops Linux capabilities, and enables no-new-privileges.

### Windows PowerShell

~~~powershell
$env:REPORTFORGE_SECRET_KEY = (py -c "import secrets; print(secrets.token_urlsafe(48))")
docker compose up --build -d
docker compose ps
docker compose logs -f reportforge
~~~

### Linux / macOS

~~~bash
export REPORTFORGE_SECRET_KEY="$(python3 -c 'import secrets; print(secrets.token_urlsafe(48))')"
docker compose up --build -d
docker compose ps
docker compose logs -f reportforge
~~~

Production mode requires a persistent secret of at least 32 characters and sets secure session cookies. Place the service behind a properly configured HTTPS reverse proxy. The container is not a substitute for host hardening, TLS configuration, firewall rules, off-site backups, monitoring, or an operational incident process.

## Workspace roles

| Capability | Administrator | Editor | Viewer |
|---|:---:|:---:|:---:|
| View clients and reports | Yes | Yes | Yes |
| Create and edit clients | Yes | Yes | No |
| Delete clients | Yes | No | No |
| Create and edit reports | Yes | Yes | No |
| Delete reports | Yes | Yes | No |
| View audit history | Yes | Yes | No |
| Manage workspace members | Yes | No | No |

An administrator can add users who have already registered for ReportForge. Invitation emails and an invitation-acceptance workflow are not implemented yet.

## CSV format

CSV import requires a header row with metric (or label / name) and value. change and notes are optional.

~~~csv
metric,value,change,notes
Website sessions,"24,860",+12%,Organic and referral traffic
Conversion rate,3.8%,+0.4 pp,Form submissions divided by sessions
Qualified leads,412,-3%,CRM export
~~~

CSV fields may be quoted; commas, line breaks, and escaped quotation marks in quoted fields are supported. The browser importer limits files to 2 MB; each report can hold up to 500 metrics.

## Important limitations — not implemented

This is a more complete development build, not a production-certified commercial SaaS. It does not currently include:
- Direct Google Analytics, Google Ads, Meta Ads, TikTok, YouTube, or Looker Studio API integrations.
- OAuth connection flows, automated data collection, provider token rotation, or scheduled imports.
- Email invitations, email-based password reset, external email delivery, client notifications, or scheduled report sending.
- A full client portal with a branded client login, multi-factor authentication, SSO, billing, subscription management, or usage metering. Share links are available, but they are read-only bearer links rather than a portal account.
- AI model integration, predictive analytics, or automated business recommendations.
- Automated server database backups, restore UI, or off-site backup verification.
- PostgreSQL support or high-availability deployment.
- Native Windows/macOS/Linux desktop installers.

## Security and data handling

- Passwords are stored as hashes, not plaintext.
- Mutating API routes require a CSRF token.
- Workspace and report access is checked server-side.
- Login attempts are throttled after repeated failures.
- The production container runs as a non-root user and persists application data separately from the image.
- SQLite is currently the only supported database. It is suitable for local evaluation and a controlled small pilot, not a high-write, multi-region enterprise service.
- Local browser mode stores drafts in browser localStorage, which is not an encrypted client-data vault.
- The backend does not currently encrypt report content at rest beyond the storage and filesystem controls provided by the deployment host.
- Use synthetic or non-sensitive data until a security/privacy review, restore drill, and production operating policy are complete.

## Tests

The repository uses Node's built-in test runner and pytest. The runtime requirements are separated from development/test requirements.

~~~bash
pip install -r requirements-dev.txt
node --check assets/reportforge.js
node --test
pytest -q
docker build -t reportforge:local .
~~~

GitHub Actions runs JavaScript syntax checks, frontend/data tests, backend API tests, and a Docker image build on pushes and pull requests.

## Project status

ReportForge is an independent software project maintained under TechValorPK. Its reporting editor and initial multi-tenant workspace backend are implemented, but provider integrations, automated email, billing, high availability, and production operations are not complete. No customer deployment, commercial availability, compliance certification, or service-level guarantee is claimed.

## Repository

- Source: https://github.com/xai-bjr/ReportForge-Complete-Enterprise-Landing-Page
- Live static preview: https://xai-bjr.github.io/ReportForge-Complete-Enterprise-Landing-Page/
- Browser editor: https://xai-bjr.github.io/ReportForge-Complete-Enterprise-Landing-Page/app.html
- GitHub profile: https://github.com/xai-bjr
- Contact: bjr.xai@gmail.com

## License

MIT. See LICENSE.
