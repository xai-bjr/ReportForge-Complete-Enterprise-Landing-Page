from __future__ import annotations

import hmac
import hashlib
import os
import re
import secrets
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path
from typing import Any, Callable

from flask import Flask, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash


SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    auth_version INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace_members (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('admin', 'editor', 'viewer')),
    created_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id, user_id)
);
CREATE TABLE IF NOT EXISTS clients (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    company TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    brand TEXT NOT NULL DEFAULT '',
    period TEXT NOT NULL DEFAULT '',
    prepared_by TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    recommendations TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'published')),
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    published_at TEXT
);
CREATE TABLE IF NOT EXISTS report_metrics (
    id TEXT PRIMARY KEY,
    report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    value TEXT NOT NULL,
    change_value TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS report_shares (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    expires_at TEXT,
    revoked_at TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_report_shares_report ON report_shares(workspace_id, report_id, created_at DESC);
CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    remote_addr TEXT NOT NULL,
    attempted_at TEXT NOT NULL,
    succeeded INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_clients_workspace ON clients(workspace_id, is_active, name);
CREATE INDEX IF NOT EXISTS idx_reports_workspace ON reports(workspace_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_metrics_report ON report_metrics(report_id, position);
CREATE INDEX IF NOT EXISTS idx_audit_workspace ON audit_events(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_attempts_lookup ON login_attempts(email, remote_addr, attempted_at);
"""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def clean_text(value: Any, limit: int, field: str, *, required: bool = False) -> str:
    if value is None:
        value = ""
    if not isinstance(value, (str, int, float)):
        raise ValueError(f"{field} must be text.")
    text = str(value).strip()
    if required and not text:
        raise ValueError(f"{field} is required.")
    if len(text) > limit:
        raise ValueError(f"{field} must be {limit} characters or fewer.")
    return text


def create_app(test_config: dict | None = None) -> Flask:
    app = Flask(__name__, static_folder="assets", static_url_path="/assets")
    app.config.update(
        SECRET_KEY=os.environ.get("REPORTFORGE_SECRET_KEY", ""),
        DATABASE=os.environ.get("REPORTFORGE_DATABASE", str(Path("instance") / "reportforge.sqlite3")),
        ENVIRONMENT=os.environ.get("REPORTFORGE_ENV", "development"),
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=os.environ.get("REPORTFORGE_ENV", "development") == "production",
        PERMANENT_SESSION_LIFETIME=timedelta(hours=8),
        MAX_CONTENT_LENGTH=3 * 1024 * 1024,
        JSON_SORT_KEYS=False,
    )
    if test_config:
        app.config.update(test_config)
    if app.config["ENVIRONMENT"] == "production":
        if len(app.config["SECRET_KEY"]) < 32:
            raise RuntimeError("Set REPORTFORGE_SECRET_KEY to a random value of at least 32 characters in production.")
        app.config["SESSION_COOKIE_SECURE"] = True
    elif not app.config["SECRET_KEY"]:
        app.config["SECRET_KEY"] = secrets.token_urlsafe(48)

    def connect_db() -> sqlite3.Connection:
        db_path = Path(app.config["DATABASE"])
        db_path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(db_path, timeout=15)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 15000")
        connection.execute("PRAGMA journal_mode = WAL")
        return connection

    def get_db() -> sqlite3.Connection:
        if "db" not in g:
            g.db = connect_db()
        return g.db

    with app.app_context():
        db = get_db()
        db.executescript(SCHEMA)
        user_columns = {row["name"] for row in db.execute("PRAGMA table_info(users)").fetchall()}
        if "auth_version" not in user_columns:
            db.execute("ALTER TABLE users ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 1")
        db.commit()
        db.close()

    @app.teardown_appcontext
    def close_db(_error: BaseException | None = None) -> None:
        db = g.pop("db", None)
        if db is not None:
            db.close()

    def audit(action: str, entity_type: str, entity_id: str = "") -> None:
        get_db().execute(
            "INSERT INTO audit_events(workspace_id,user_id,action,entity_type,entity_id,created_at) VALUES(?,?,?,?,?,?)",
            (g.workspace_id, g.user["id"], action, entity_type, entity_id, utc_now()),
        )

    def csrf_token() -> str:
        token = session.get("_csrf")
        if not token:
            token = secrets.token_urlsafe(32)
            session["_csrf"] = token
        return token

    def require_csrf(func: Callable) -> Callable:
        @wraps(func)
        def wrapper(*args, **kwargs):
            expected = session.get("_csrf", "")
            supplied = request.headers.get("X-CSRF-Token", "")
            if not expected or not supplied or not hmac.compare_digest(expected, supplied):
                return jsonify(error="CSRF validation failed. Refresh the page and retry."), 403
            return func(*args, **kwargs)
        return wrapper

    def require_auth(func: Callable) -> Callable:
        @wraps(func)
        def wrapper(*args, **kwargs):
            user_id = session.get("user_id")
            workspace_id = session.get("workspace_id")
            if not user_id or not workspace_id:
                return jsonify(error="Sign in is required."), 401
            db = get_db()
            row = db.execute(
                """SELECT u.id,u.email,u.full_name,u.is_active,u.auth_version,m.role,w.id AS workspace_id,w.name AS workspace_name
                   FROM users u
                   JOIN workspace_members m ON m.user_id=u.id
                   JOIN workspaces w ON w.id=m.workspace_id
                   WHERE u.id=? AND w.id=?""",
                (user_id, workspace_id),
            ).fetchone()
            if not row or not row["is_active"]:
                session.clear()
                return jsonify(error="This account is inactive or no longer has workspace access."), 401
            if session.get("auth_version") != row["auth_version"]:
                session.clear()
                return jsonify(error="Your session has expired because your account credentials changed. Sign in again."), 401
            g.user = dict(row)
            g.workspace_id = row["workspace_id"]
            return func(*args, **kwargs)
        return wrapper

    def require_role(*roles: str) -> Callable:
        def decorator(func: Callable) -> Callable:
            @wraps(func)
            def wrapper(*args, **kwargs):
                if g.user["role"] not in roles:
                    return jsonify(error="Your workspace role does not allow this action."), 403
                return func(*args, **kwargs)
            return wrapper
        return decorator

    def json_body() -> dict:
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ValueError("A JSON request body is required.")
        return data

    def serialise_client(row: sqlite3.Row) -> dict:
        return {
            "id": row["id"], "name": row["name"], "company": row["company"],
            "email": row["email"], "notes": row["notes"], "isActive": bool(row["is_active"]),
            "createdAt": row["created_at"], "updatedAt": row["updated_at"],
        }

    def serialise_report(row: sqlite3.Row) -> dict:
        metrics = get_db().execute(
            "SELECT id,label,value,change_value,notes,position FROM report_metrics WHERE report_id=? ORDER BY position,id",
            (row["id"],),
        ).fetchall()
        client_row = None
        if row["client_id"]:
            client_row = get_db().execute(
                "SELECT name FROM clients WHERE id=? AND workspace_id=?",
                (row["client_id"], row["workspace_id"]),
            ).fetchone()
        return {
            "id": row["id"], "clientId": row["client_id"], "client": client_row["name"] if client_row else "",
            "title": row["title"],
            "brand": row["brand"], "period": row["period"], "preparedBy": row["prepared_by"],
            "summary": row["summary"], "recommendations": row["recommendations"],
            "status": row["status"], "createdAt": row["created_at"], "updatedAt": row["updated_at"],
            "publishedAt": row["published_at"],
            "metrics": [{
                "id": m["id"], "label": m["label"], "value": m["value"],
                "change": m["change_value"], "notes": m["notes"],
            } for m in metrics],
        }

    def save_report_payload(data: dict, report_id: str, *, create: bool) -> dict:
        db = get_db()
        title = clean_text(data.get("title"), 120, "Report title", required=True)
        client_id = clean_text(data.get("clientId"), 80, "Client ID")
        if client_id:
            client = db.execute("SELECT id FROM clients WHERE id=? AND workspace_id=?", (client_id, g.workspace_id)).fetchone()
            if not client:
                raise ValueError("The selected client is not in this workspace.")
        brand = clean_text(data.get("brand"), 120, "Brand")
        period = clean_text(data.get("period"), 80, "Reporting period")
        prepared_by = clean_text(data.get("preparedBy"), 120, "Prepared by")
        summary = clean_text(data.get("summary"), 4000, "Summary")
        recommendations = clean_text(data.get("recommendations"), 4000, "Recommendations")
        status = clean_text(data.get("status", "draft"), 12, "Status")
        if status not in {"draft", "published"}:
            raise ValueError("Status must be draft or published.")
        raw_metrics = data.get("metrics", [])
        if not isinstance(raw_metrics, list) or len(raw_metrics) > 500:
            raise ValueError("A report can contain no more than 500 metrics.")
        metrics = []
        for index, metric in enumerate(raw_metrics):
            if not isinstance(metric, dict):
                raise ValueError("Each metric must be an object.")
            metrics.append((
                uuid.uuid4().hex,
                clean_text(metric.get("label"), 100, "Metric name", required=True),
                clean_text(metric.get("value"), 80, "Metric value", required=True),
                clean_text(metric.get("change"), 60, "Metric change"),
                clean_text(metric.get("notes"), 500, "Metric notes"),
                index,
            ))
        now = utc_now()
        db.execute("BEGIN IMMEDIATE")
        existing = db.execute("SELECT id,created_at,published_at,status FROM reports WHERE id=? AND workspace_id=?", (report_id, g.workspace_id)).fetchone()
        if create and existing:
            raise ValueError("A report with this identifier already exists.")
        if not create and not existing:
            raise LookupError("Report not found.")
        if create:
            db.execute(
                """INSERT INTO reports(id,workspace_id,client_id,title,brand,period,prepared_by,summary,recommendations,status,created_by,created_at,updated_at,published_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (report_id, g.workspace_id, client_id or None, title, brand, period, prepared_by, summary, recommendations, status, g.user["id"], now, now, now if status == "published" else None),
            )
            audit("report.created", "report", report_id)
        else:
            published_at = existing["published_at"] or (now if status == "published" else None)
            db.execute(
                """UPDATE reports SET client_id=?,title=?,brand=?,period=?,prepared_by=?,summary=?,recommendations=?,status=?,updated_at=?,published_at=?
                   WHERE id=? AND workspace_id=?""",
                (client_id or None, title, brand, period, prepared_by, summary, recommendations, status, now, published_at, report_id, g.workspace_id),
            )
            if existing["status"] == "published" and status == "draft":
                db.execute(
                    "UPDATE report_shares SET revoked_at=? WHERE report_id=? AND workspace_id=? AND revoked_at IS NULL",
                    (now, report_id, g.workspace_id),
                )
                audit("report.shares_revoked_on_draft", "report", report_id)
            audit("report.updated", "report", report_id)
        db.execute("DELETE FROM report_metrics WHERE report_id=?", (report_id,))
        db.executemany(
            "INSERT INTO report_metrics(id,report_id,label,value,change_value,notes,position) VALUES(?,?,?,?,?,?,?)",
            [(m[0], report_id, m[1], m[2], m[3], m[4], m[5]) for m in metrics],
        )
        db.commit()
        row = db.execute("SELECT * FROM reports WHERE id=? AND workspace_id=?", (report_id, g.workspace_id)).fetchone()
        return serialise_report(row)

    @app.after_request
    def security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com data:; "
            "img-src 'self' data:; connect-src 'self'; object-src 'none'; "
            "base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
        )
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        if request.is_secure and app.config["ENVIRONMENT"] == "production":
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        return response

    @app.errorhandler(413)
    def request_too_large(_error):
        return jsonify(error="Request is too large."), 413

    @app.errorhandler(sqlite3.IntegrityError)
    def integrity_error(_error):
        return jsonify(error="The request conflicts with existing workspace data."), 409

    @app.get("/")
    def landing():
        return send_from_directory(".", "index.html")

    @app.get("/app.html")
    def app_page():
        return send_from_directory(".", "app.html")

    @app.get("/shared-report.html")
    def shared_report_page():
        return send_from_directory(".", "shared-report.html")

    @app.get("/health")
    def health():
        get_db().execute("SELECT 1").fetchone()
        return jsonify(status="ok", service="reportforge")

    @app.get("/api/session")
    def session_info():
        token = csrf_token()
        user_id = session.get("user_id")
        workspace_id = session.get("workspace_id")
        if not user_id or not workspace_id:
            return jsonify(authenticated=False, csrfToken=token)
        row = get_db().execute(
            """SELECT u.id,u.email,u.full_name,u.auth_version,m.role,w.id AS workspace_id,w.name AS workspace_name
               FROM users u JOIN workspace_members m ON m.user_id=u.id JOIN workspaces w ON w.id=m.workspace_id
               WHERE u.id=? AND w.id=? AND u.is_active=1""",
            (user_id, workspace_id),
        ).fetchone()
        if not row or session.get("auth_version") != row["auth_version"]:
            session.clear()
            return jsonify(authenticated=False, csrfToken=csrf_token())
        return jsonify(authenticated=True, csrfToken=token, user={
            "id": row["id"], "email": row["email"], "fullName": row["full_name"],
            "role": row["role"], "workspaceId": row["workspace_id"], "workspaceName": row["workspace_name"],
        })

    @app.post("/api/auth/register")
    @require_csrf
    def register():
        try:
            data = json_body()
            email = clean_text(data.get("email"), 254, "Email", required=True).lower()
            full_name = clean_text(data.get("fullName"), 120, "Full name", required=True)
            workspace_name = clean_text(data.get("workspaceName") or full_name + "'s workspace", 120, "Workspace")
            password = data.get("password")
            if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
                raise ValueError("Enter a valid email address.")
            if not isinstance(password, str) or len(password) < 12 or len(password) > 200:
                raise ValueError("Password must be between 12 and 200 characters.")
            user_id, workspace_id = uuid.uuid4().hex, uuid.uuid4().hex
            now = utc_now()
            db = get_db()
            db.execute("BEGIN IMMEDIATE")
            db.execute(
                "INSERT INTO users(id,email,full_name,password_hash,created_at) VALUES(?,?,?,?,?)",
                (user_id, email, full_name, generate_password_hash(password), now),
            )
            db.execute("INSERT INTO workspaces(id,name,created_at) VALUES(?,?,?)", (workspace_id, workspace_name, now))
            db.execute("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)", (workspace_id, user_id, "admin", now))
            db.commit()
            session.clear()
            session.permanent = True
            session["user_id"], session["workspace_id"] = user_id, workspace_id
            session["auth_version"] = 1
            token = csrf_token()
            g.workspace_id, g.user = workspace_id, {"id": user_id}
            audit("workspace.created", "workspace", workspace_id)
            db.commit()
            return jsonify(ok=True, csrfToken=token), 201
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except sqlite3.IntegrityError:
            get_db().rollback()
            return jsonify(error="An account with that email already exists."), 409

    @app.post("/api/auth/login")
    @require_csrf
    def login():
        try:
            data = json_body()
            email = clean_text(data.get("email"), 254, "Email", required=True).lower()
            password = data.get("password")
            if not isinstance(password, str):
                raise ValueError("Password is required.")
            db = get_db()
            now = datetime.now(timezone.utc)
            since = (now - timedelta(minutes=15)).isoformat(timespec="seconds")
            remote = request.remote_addr or "unknown"
            failures = db.execute(
                "SELECT COUNT(*) FROM login_attempts WHERE email=? AND remote_addr=? AND succeeded=0 AND attempted_at>=?",
                (email, remote, since),
            ).fetchone()[0]
            if failures >= 5:
                return jsonify(error="Too many sign-in attempts. Try again in 15 minutes."), 429
            user = db.execute("SELECT * FROM users WHERE email=? COLLATE NOCASE", (email,)).fetchone()
            if not user or not user["is_active"] or not check_password_hash(user["password_hash"], password):
                db.execute("INSERT INTO login_attempts(email,remote_addr,attempted_at,succeeded) VALUES(?,?,?,0)", (email, remote, utc_now()))
                db.commit()
                return jsonify(error="Email or password is incorrect."), 401
            membership = db.execute(
                "SELECT workspace_id FROM workspace_members WHERE user_id=? ORDER BY created_at LIMIT 1", (user["id"],)
            ).fetchone()
            if not membership:
                return jsonify(error="This account is not assigned to a workspace."), 403
            session.clear()
            session.permanent = True
            session["user_id"], session["workspace_id"] = user["id"], membership["workspace_id"]
            session["auth_version"] = user["auth_version"]
            token = csrf_token()
            db.execute("UPDATE users SET last_login_at=? WHERE id=?", (utc_now(), user["id"]))
            db.execute("DELETE FROM login_attempts WHERE email=? AND remote_addr=?", (email, remote))
            db.commit()
            return jsonify(ok=True, csrfToken=token)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.post("/api/auth/logout")
    @require_auth
    @require_csrf
    def logout():
        audit("auth.logout", "user", g.user["id"])
        get_db().commit()
        session.clear()
        return jsonify(ok=True)

    @app.post("/api/auth/password")
    @require_auth
    @require_csrf
    def change_password():
        try:
            data = json_body()
            current_password = data.get("currentPassword")
            new_password = data.get("newPassword")
            if not isinstance(current_password, str) or not isinstance(new_password, str):
                raise ValueError("Current and new passwords are required.")
            if len(new_password) < 12 or len(new_password) > 200:
                raise ValueError("New password must be between 12 and 200 characters.")
            user = get_db().execute("SELECT password_hash FROM users WHERE id=?", (g.user["id"],)).fetchone()
            if not user or not check_password_hash(user["password_hash"], current_password):
                return jsonify(error="Current password is incorrect."), 400
            if check_password_hash(user["password_hash"], new_password):
                raise ValueError("Choose a new password different from your current password.")
            get_db().execute(
                "UPDATE users SET password_hash=?,auth_version=auth_version+1 WHERE id=?",
                (generate_password_hash(new_password), g.user["id"]),
            )
            new_version = get_db().execute("SELECT auth_version FROM users WHERE id=?", (g.user["id"],)).fetchone()["auth_version"]
            session["auth_version"] = new_version
            audit("auth.password_changed", "user", g.user["id"])
            get_db().commit()
            return jsonify(ok=True)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.get("/api/workspaces")
    @require_auth
    def list_workspaces():
        rows = get_db().execute(
            """SELECT w.id,w.name,m.role
               FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
               WHERE m.user_id=? ORDER BY w.created_at,w.name""",
            (g.user["id"],),
        ).fetchall()
        return jsonify(workspaces=[{
            "id": row["id"], "name": row["name"], "role": row["role"],
            "active": row["id"] == g.workspace_id,
        } for row in rows])

    @app.post("/api/workspaces/activate")
    @require_auth
    @require_csrf
    def activate_workspace():
        try:
            workspace_id = clean_text(json_body().get("workspaceId"), 80, "Workspace ID", required=True)
            membership = get_db().execute(
                "SELECT role FROM workspace_members WHERE user_id=? AND workspace_id=?",
                (g.user["id"], workspace_id),
            ).fetchone()
            if not membership:
                return jsonify(error="You are not a member of that workspace."), 403
            audit("workspace.switched", "workspace", workspace_id)
            get_db().commit()
            session["workspace_id"] = workspace_id
            return jsonify(ok=True)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.get("/api/clients")
    @require_auth
    def list_clients():
        rows = get_db().execute(
            "SELECT * FROM clients WHERE workspace_id=? ORDER BY is_active DESC,name COLLATE NOCASE",
            (g.workspace_id,),
        ).fetchall()
        return jsonify(clients=[serialise_client(row) for row in rows])

    @app.post("/api/clients")
    @require_auth
    @require_csrf
    @require_role("admin", "editor")
    def create_client():
        try:
            data = json_body()
            name = clean_text(data.get("name"), 120, "Client name", required=True)
            client_id, now = uuid.uuid4().hex, utc_now()
            db = get_db()
            db.execute(
                "INSERT INTO clients(id,workspace_id,name,company,email,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                (client_id, g.workspace_id, name, clean_text(data.get("company"), 120, "Company"),
                 clean_text(data.get("email"), 254, "Client email"), clean_text(data.get("notes"), 2000, "Client notes"), now, now),
            )
            audit("client.created", "client", client_id)
            db.commit()
            row = db.execute("SELECT * FROM clients WHERE id=?", (client_id,)).fetchone()
            return jsonify(client=serialise_client(row)), 201
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.get("/api/clients/<client_id>")
    @require_auth
    def get_client(client_id: str):
        row = get_db().execute(
            "SELECT * FROM clients WHERE id=? AND workspace_id=?",
            (client_id, g.workspace_id),
        ).fetchone()
        if not row:
            return jsonify(error="Client not found."), 404
        return jsonify(client=serialise_client(row))

    @app.put("/api/clients/<client_id>")
    @require_auth
    @require_csrf
    @require_role("admin", "editor")
    def update_client(client_id: str):
        try:
            data = json_body()
            name = clean_text(data.get("name"), 120, "Client name", required=True)
            db = get_db()
            result = db.execute(
                "UPDATE clients SET name=?,company=?,email=?,notes=?,is_active=?,updated_at=? WHERE id=? AND workspace_id=?",
                (name, clean_text(data.get("company"), 120, "Company"), clean_text(data.get("email"), 254, "Client email"),
                 clean_text(data.get("notes"), 2000, "Client notes"), 1 if data.get("isActive", True) else 0,
                 utc_now(), client_id, g.workspace_id),
            )
            if result.rowcount != 1:
                return jsonify(error="Client not found."), 404
            audit("client.updated", "client", client_id)
            db.commit()
            row = db.execute("SELECT * FROM clients WHERE id=?", (client_id,)).fetchone()
            return jsonify(client=serialise_client(row))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.delete("/api/clients/<client_id>")
    @require_auth
    @require_csrf
    @require_role("admin")
    def delete_client(client_id: str):
        db = get_db()
        result = db.execute("DELETE FROM clients WHERE id=? AND workspace_id=?", (client_id, g.workspace_id))
        if result.rowcount != 1:
            return jsonify(error="Client not found."), 404
        audit("client.deleted", "client", client_id)
        db.commit()
        return jsonify(ok=True)

    @app.get("/api/reports")
    @require_auth
    def list_reports():
        rows = get_db().execute(
            "SELECT * FROM reports WHERE workspace_id=? ORDER BY updated_at DESC",
            (g.workspace_id,),
        ).fetchall()
        return jsonify(reports=[serialise_report(row) for row in rows])

    @app.post("/api/reports")
    @require_auth
    @require_csrf
    @require_role("admin", "editor")
    def create_report():
        try:
            data = json_body()
            report_id = clean_text(data.get("id") or uuid.uuid4().hex, 80, "Report ID", required=True)
            return jsonify(report=save_report_payload(data, report_id, create=True)), 201
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except LookupError as exc:
            return jsonify(error=str(exc)), 404

    @app.get("/api/reports/<report_id>")
    @require_auth
    def get_report(report_id: str):
        row = get_db().execute("SELECT * FROM reports WHERE id=? AND workspace_id=?", (report_id, g.workspace_id)).fetchone()
        if not row:
            return jsonify(error="Report not found."), 404
        return jsonify(report=serialise_report(row))

    @app.put("/api/reports/<report_id>")
    @require_auth
    @require_csrf
    @require_role("admin", "editor")
    def update_report(report_id: str):
        try:
            return jsonify(report=save_report_payload(json_body(), report_id, create=False))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except LookupError as exc:
            return jsonify(error=str(exc)), 404

    @app.delete("/api/reports/<report_id>")
    @require_auth
    @require_csrf
    @require_role("admin", "editor")
    def delete_report(report_id: str):
        db = get_db()
        result = db.execute("DELETE FROM reports WHERE id=? AND workspace_id=?", (report_id, g.workspace_id))
        if result.rowcount != 1:
            return jsonify(error="Report not found."), 404
        audit("report.deleted", "report", report_id)
        db.commit()
        return jsonify(ok=True)

    @app.get("/api/workspace/members")
    @require_auth
    @require_role("admin")
    def list_members():
        rows = get_db().execute(
            """SELECT u.id,u.email,u.full_name,m.role,m.created_at
               FROM workspace_members m JOIN users u ON u.id=m.user_id
               WHERE m.workspace_id=? ORDER BY m.created_at""",
            (g.workspace_id,),
        ).fetchall()
        return jsonify(members=[{
            "id": row["id"], "email": row["email"], "fullName": row["full_name"],
            "role": row["role"], "joinedAt": row["created_at"],
        } for row in rows])

    @app.post("/api/workspace/members")
    @require_auth
    @require_csrf
    @require_role("admin")
    def add_member():
        try:
            data = json_body()
            email = clean_text(data.get("email"), 254, "Email", required=True).lower()
            role = clean_text(data.get("role", "viewer"), 12, "Role")
            if role not in {"admin", "editor", "viewer"}:
                raise ValueError("Role must be admin, editor, or viewer.")
            user = get_db().execute("SELECT id FROM users WHERE email=? COLLATE NOCASE AND is_active=1", (email,)).fetchone()
            if not user:
                return jsonify(error="That user must create an account before joining this workspace."), 404
            get_db().execute(
                "INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)",
                (g.workspace_id, user["id"], role, utc_now()),
            )
            audit("member.added", "user", user["id"])
            get_db().commit()
            return jsonify(ok=True), 201
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except sqlite3.IntegrityError:
            get_db().rollback()
            return jsonify(error="This user is already a member of the workspace."), 409

    @app.patch("/api/workspace/members/<member_id>")
    @require_auth
    @require_csrf
    @require_role("admin")
    def change_member_role(member_id: str):
        try:
            role = clean_text(json_body().get("role"), 12, "Role", required=True)
            if role not in {"admin", "editor", "viewer"}:
                raise ValueError("Role must be admin, editor, or viewer.")
            if member_id == g.user["id"] and role != "admin":
                return jsonify(error="You cannot remove your own administrator role."), 400
            result = get_db().execute(
                "UPDATE workspace_members SET role=? WHERE workspace_id=? AND user_id=?",
                (role, g.workspace_id, member_id),
            )
            if result.rowcount != 1:
                return jsonify(error="Workspace member not found."), 404
            audit("member.role_changed", "user", member_id)
            get_db().commit()
            return jsonify(ok=True)
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.delete("/api/workspace/members/<member_id>")
    @require_auth
    @require_csrf
    @require_role("admin")
    def remove_member(member_id: str):
        if member_id == g.user["id"]:
            return jsonify(error="You cannot remove yourself from your own workspace."), 400
        db = get_db()
        result = db.execute("DELETE FROM workspace_members WHERE workspace_id=? AND user_id=?", (g.workspace_id, member_id))
        if result.rowcount != 1:
            return jsonify(error="Workspace member not found."), 404
        audit("member.removed", "user", member_id)
        db.commit()
        return jsonify(ok=True)

    @app.get("/api/reports/<report_id>/shares")
    @require_auth
    @require_role("admin", "editor")
    def list_report_shares(report_id: str):
        report = get_db().execute(
            "SELECT id FROM reports WHERE id=? AND workspace_id=?",
            (report_id, g.workspace_id),
        ).fetchone()
        if not report:
            return jsonify(error="Report not found."), 404
        rows = get_db().execute(
            """SELECT id,label,expires_at,revoked_at,created_at
               FROM report_shares WHERE report_id=? AND workspace_id=?
               ORDER BY created_at DESC""",
            (report_id, g.workspace_id),
        ).fetchall()
        return jsonify(shares=[{
            "id": row["id"], "label": row["label"], "expiresAt": row["expires_at"],
            "revokedAt": row["revoked_at"], "createdAt": row["created_at"],
            "active": row["revoked_at"] is None and (row["expires_at"] is None or row["expires_at"] > utc_now()),
        } for row in rows])

    @app.post("/api/reports/<report_id>/shares")
    @require_auth
    @require_csrf
    @require_role("admin", "editor")
    def create_report_share(report_id: str):
        try:
            data = json_body()
            label = clean_text(data.get("label", "Client report link"), 120, "Share label")
            expiry_days = data.get("expiryDays", 30)
            if not isinstance(expiry_days, int) or expiry_days < 1 or expiry_days > 90:
                raise ValueError("Share expiry must be between 1 and 90 days.")
            db = get_db()
            report = db.execute(
                "SELECT id,status FROM reports WHERE id=? AND workspace_id=?",
                (report_id, g.workspace_id),
            ).fetchone()
            if not report:
                return jsonify(error="Report not found."), 404
            if report["status"] != "published":
                return jsonify(error="Publish the report before creating a client link."), 409
            raw_token = secrets.token_urlsafe(32)
            token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
            share_id = uuid.uuid4().hex
            created_at = utc_now()
            expires_at = (datetime.now(timezone.utc) + timedelta(days=expiry_days)).isoformat(timespec="seconds")
            db.execute(
                """INSERT INTO report_shares(id,workspace_id,report_id,token_hash,label,expires_at,created_by,created_at)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (share_id, g.workspace_id, report_id, token_hash, label, expires_at, g.user["id"], created_at),
            )
            audit("report.share_created", "report_share", share_id)
            db.commit()
            return jsonify(share={
                "id": share_id, "token": raw_token, "label": label,
                "expiresAt": expires_at, "createdAt": created_at,
            }), 201
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.delete("/api/reports/<report_id>/shares/<share_id>")
    @require_auth
    @require_csrf
    @require_role("admin", "editor")
    def revoke_report_share(report_id: str, share_id: str):
        db = get_db()
        result = db.execute(
            """UPDATE report_shares SET revoked_at=?
               WHERE id=? AND report_id=? AND workspace_id=? AND revoked_at IS NULL""",
            (utc_now(), share_id, report_id, g.workspace_id),
        )
        if result.rowcount != 1:
            return jsonify(error="Active report link not found."), 404
        audit("report.share_revoked", "report_share", share_id)
        db.commit()
        return jsonify(ok=True)

    @app.get("/api/public/reports")
    def get_public_report():
        token = request.headers.get("X-Report-Share-Token", "")
        if not token or len(token) > 160:
            return jsonify(error="Report link is invalid or no longer available."), 404
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        row = get_db().execute(
            """SELECT s.id AS share_id,s.expires_at,s.revoked_at,r.*
               FROM report_shares s JOIN reports r ON r.id=s.report_id AND r.workspace_id=s.workspace_id
               WHERE s.token_hash=?""",
            (token_hash,),
        ).fetchone()
        if not row or row["revoked_at"] is not None or row["status"] != "published":
            return jsonify(error="Report link is invalid or no longer available."), 404
        if row["expires_at"] and datetime.fromisoformat(row["expires_at"]) <= datetime.now(timezone.utc):
            return jsonify(error="Report link has expired."), 410
        metrics = get_db().execute(
            """SELECT label,value,change_value,notes FROM report_metrics
               WHERE report_id=? ORDER BY position,id""",
            (row["id"],),
        ).fetchall()
        client_name = ""
        if row["client_id"]:
            client = get_db().execute(
                "SELECT name FROM clients WHERE id=? AND workspace_id=?",
                (row["client_id"], row["workspace_id"]),
            ).fetchone()
            client_name = client["name"] if client else ""
        response = jsonify(report={
            "title": row["title"], "client": client_name, "brand": row["brand"],
            "period": row["period"], "preparedBy": row["prepared_by"],
            "summary": row["summary"], "recommendations": row["recommendations"],
            "publishedAt": row["published_at"],
            "metrics": [{
                "label": metric["label"], "value": metric["value"],
                "change": metric["change_value"], "notes": metric["notes"],
            } for metric in metrics],
        })
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        return response

    @app.get("/api/audit")
    @require_auth
    @require_role("admin", "editor")
    def audit_history():
        rows = get_db().execute(
            """SELECT a.id,a.action,a.entity_type,a.entity_id,a.created_at,u.full_name
               FROM audit_events a LEFT JOIN users u ON u.id=a.user_id
               WHERE a.workspace_id=? ORDER BY a.id DESC LIMIT 200""",
            (g.workspace_id,),
        ).fetchall()
        return jsonify(events=[{
            "id": row["id"], "action": row["action"], "entityType": row["entity_type"],
            "entityId": row["entity_id"], "createdAt": row["created_at"], "actor": row["full_name"] or "Former user",
        } for row in rows])

    @app.get("/api/backup")
    @require_auth
    @require_role("admin")
    def export_workspace_backup():
        db = get_db()
        workspace = db.execute("SELECT id,name FROM workspaces WHERE id=?", (g.workspace_id,)).fetchone()
        clients_rows = db.execute(
            "SELECT * FROM clients WHERE workspace_id=? ORDER BY created_at",
            (g.workspace_id,),
        ).fetchall()
        reports_rows = db.execute(
            "SELECT * FROM reports WHERE workspace_id=? ORDER BY created_at",
            (g.workspace_id,),
        ).fetchall()
        audit_rows = db.execute(
            "SELECT action,entity_type,entity_id,created_at FROM audit_events WHERE workspace_id=? ORDER BY id DESC LIMIT 500",
            (g.workspace_id,),
        ).fetchall()
        return jsonify({
            "schemaVersion": 1,
            "exportedAt": utc_now(),
            "workspace": {"id": workspace["id"], "name": workspace["name"]},
            "clients": [serialise_client(row) for row in clients_rows],
            "reports": [serialise_report(row) for row in reports_rows],
            "auditEvents": [dict(row) for row in audit_rows],
        })

    @app.post("/api/backup/restore")
    @require_auth
    @require_csrf
    @require_role("admin")
    def restore_workspace_backup():
        db = get_db()
        try:
            data = json_body()
            raw_clients = data.get("clients", [])
            raw_reports = data.get("reports", [])
            if not isinstance(raw_clients, list) or len(raw_clients) > 500:
                raise ValueError("Backup must contain no more than 500 clients.")
            if not isinstance(raw_reports, list) or len(raw_reports) > 500:
                raise ValueError("Backup must contain no more than 500 reports.")
            prepared_clients = []
            for item in raw_clients:
                if not isinstance(item, dict):
                    raise ValueError("Each backup client must be an object.")
                prepared_clients.append({
                    "old_id": clean_text(item.get("id"), 100, "Client ID"),
                    "name": clean_text(item.get("name"), 120, "Client name", required=True),
                    "company": clean_text(item.get("company"), 120, "Company"),
                    "email": clean_text(item.get("email"), 254, "Client email"),
                    "notes": clean_text(item.get("notes"), 2000, "Client notes"),
                    "active": 1 if item.get("isActive", True) else 0,
                })
            prepared_reports = []
            for item in raw_reports:
                if not isinstance(item, dict):
                    raise ValueError("Each backup report must be an object.")
                metrics = item.get("metrics", [])
                if not isinstance(metrics, list) or len(metrics) > 500:
                    raise ValueError("Each report may contain up to 500 metrics.")
                prepared_metrics = []
                for metric in metrics:
                    if not isinstance(metric, dict):
                        raise ValueError("Each metric must be an object.")
                    prepared_metrics.append((
                        clean_text(metric.get("label"), 100, "Metric name", required=True),
                        clean_text(metric.get("value"), 80, "Metric value", required=True),
                        clean_text(metric.get("change"), 60, "Metric change"),
                        clean_text(metric.get("notes"), 500, "Metric notes"),
                    ))
                status = clean_text(item.get("status", "draft"), 12, "Report status")
                if status not in {"draft", "published"}:
                    raise ValueError("Report status must be draft or published.")
                prepared_reports.append({
                    "old_client_id": clean_text(item.get("clientId"), 100, "Client ID"),
                    "title": clean_text(item.get("title"), 120, "Report title", required=True),
                    "brand": clean_text(item.get("brand"), 120, "Brand"),
                    "period": clean_text(item.get("period"), 80, "Reporting period"),
                    "prepared_by": clean_text(item.get("preparedBy"), 120, "Prepared by"),
                    "summary": clean_text(item.get("summary"), 4000, "Summary"),
                    "recommendations": clean_text(item.get("recommendations"), 4000, "Recommendations"),
                    "status": status,
                    "metrics": prepared_metrics,
                })
            client_map = {}
            now = utc_now()
            db.execute("BEGIN IMMEDIATE")
            for client in prepared_clients:
                new_id = uuid.uuid4().hex
                if client["old_id"]:
                    client_map[client["old_id"]] = new_id
                db.execute(
                    """INSERT INTO clients(id,workspace_id,name,company,email,notes,is_active,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?,?)""",
                    (new_id, g.workspace_id, client["name"], client["company"], client["email"],
                     client["notes"], client["active"], now, now),
                )
            for report in prepared_reports:
                report_id = uuid.uuid4().hex
                client_id = client_map.get(report["old_client_id"])
                if report["old_client_id"] and not client_id:
                    raise ValueError("A report refers to a client that is not included in the backup.")
                published_at = now if report["status"] == "published" else None
                db.execute(
                    """INSERT INTO reports(id,workspace_id,client_id,title,brand,period,prepared_by,summary,recommendations,status,created_by,created_at,updated_at,published_at)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (report_id, g.workspace_id, client_id, report["title"], report["brand"], report["period"],
                     report["prepared_by"], report["summary"], report["recommendations"], report["status"],
                     g.user["id"], now, now, published_at),
                )
                db.executemany(
                    """INSERT INTO report_metrics(id,report_id,label,value,change_value,notes,position)
                       VALUES(?,?,?,?,?,?,?)""",
                    [(uuid.uuid4().hex, report_id, metric[0], metric[1], metric[2], metric[3], index)
                     for index, metric in enumerate(report["metrics"])],
                )
            audit("workspace.backup_restored", "workspace", g.workspace_id)
            db.commit()
            return jsonify(ok=True, restoredClients=len(prepared_clients), restoredReports=len(prepared_reports)), 200
        except ValueError as exc:
            db.rollback()
            return jsonify(error=str(exc)), 400

    return app


app = create_app()

if __name__ == "__main__":
    debug = os.environ.get("REPORTFORGE_DEBUG", "0") == "1"
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "8000")), debug=debug)
