import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import create_app


@pytest.fixture()
def app(tmp_path):
    return create_app({
        "TESTING": True,
        "SECRET_KEY": "test-only-secret-key-that-is-long-enough",
        "DATABASE": str(tmp_path / "reportforge-test.sqlite3"),
        "ENVIRONMENT": "test",
        "SESSION_COOKIE_SECURE": False,
    })


@pytest.fixture()
def client(app):
    return app.test_client()


def csrf(client):
    response = client.get("/api/session")
    assert response.status_code == 200
    return response.get_json()["csrfToken"]


def register(client, email="owner@example.com", name="Workspace Owner", password="correct-horse-battery"):
    token = csrf(client)
    response = client.post(
        "/api/auth/register",
        json={"email": email, "fullName": name, "workspaceName": "Studio Workspace", "password": password},
        headers={"X-CSRF-Token": token},
    )
    return response


def headers(client):
    return {"X-CSRF-Token": csrf(client)}


def test_registration_creates_admin_workspace_and_csrf(client):
    response = register(client)
    assert response.status_code == 201
    session = client.get("/api/session").get_json()
    assert session["authenticated"] is True
    assert session["user"]["role"] == "admin"
    assert session["user"]["workspaceName"] == "Studio Workspace"


def test_registration_rejects_short_password(client):
    token = csrf(client)
    response = client.post(
        "/api/auth/register",
        json={"email": "weak@example.com", "fullName": "Weak Password", "password": "short"},
        headers={"X-CSRF-Token": token},
    )
    assert response.status_code == 400
    assert "12 and 200" in response.get_json()["error"]


def test_api_rejects_mutation_without_csrf(client):
    register(client)
    response = client.post("/api/clients", json={"name": "Acme"})
    assert response.status_code == 403


def test_client_and_report_crud_with_metrics_and_audit(client):
    assert register(client).status_code == 201
    token_headers = headers(client)

    created_client = client.post(
        "/api/clients",
        json={"name": "Acme", "company": "Acme Group", "email": "reports@acme.example", "notes": "Monthly client"},
        headers=token_headers,
    )
    assert created_client.status_code == 201
    client_id = created_client.get_json()["client"]["id"]

    report_payload = {
        "id": "report-001", "clientId": client_id, "title": "November Report",
        "brand": "Studio North", "period": "November 2026", "preparedBy": "Analyst",
        "summary": "Results were mixed.", "recommendations": "Review lead quality.",
        "metrics": [{"id": "metric-1", "label": "Sessions", "value": "1200", "change": "+12%", "notes": "CSV import"}],
    }
    created_report = client.post("/api/reports", json=report_payload, headers=token_headers)
    assert created_report.status_code == 201
    report = created_report.get_json()["report"]
    assert report["clientId"] == client_id
    assert report["metrics"][0]["label"] == "Sessions"

    report_payload["summary"] = "Updated summary."
    updated = client.put("/api/reports/report-001", json=report_payload, headers=headers(client))
    assert updated.status_code == 200
    assert updated.get_json()["report"]["summary"] == "Updated summary."

    listed = client.get("/api/reports").get_json()["reports"]
    assert len(listed) == 1
    assert listed[0]["metrics"][0]["value"] == "1200"

    audit_events = client.get("/api/audit").get_json()["events"]
    actions = [event["action"] for event in audit_events]
    assert "client.created" in actions
    assert "report.created" in actions
    assert "report.updated" in actions


def test_workspace_data_isolation_between_accounts(app):
    owner = app.test_client()
    second = app.test_client()
    assert register(owner).status_code == 201
    assert register(second, "other@example.com", "Other Owner").status_code == 201

    created = owner.post("/api/clients", json={"name": "Private Client"}, headers=headers(owner))
    client_id = created.get_json()["client"]["id"]
    report = owner.post(
        "/api/reports",
        json={"id": "private-report", "title": "Private Report", "metrics": []},
        headers=headers(owner),
    )
    assert report.status_code == 201

    assert second.get("/api/clients").get_json()["clients"] == []
    assert second.get("/api/reports").get_json()["reports"] == []
    assert second.get(f"/api/clients/{client_id}").status_code == 404


def test_viewer_can_read_but_cannot_create_or_edit(app):
    owner = app.test_client()
    viewer = app.test_client()
    assert register(owner).status_code == 201
    assert register(viewer, "viewer@example.com", "Read Only User").status_code == 201

    member_response = owner.post(
        "/api/workspace/members",
        json={"email": "viewer@example.com", "role": "viewer"},
        headers=headers(owner),
    )
    assert member_response.status_code == 201

    # The account's default workspace is replaced for this browser session with
    # the workspace to which the administrator added the user.
    owner_session = owner.get("/api/session").get_json()
    with viewer.session_transaction() as sess:
        sess["workspace_id"] = owner_session["user"]["workspaceId"]

    assert viewer.get("/api/reports").status_code == 200
    forbidden = viewer.post(
        "/api/reports",
        json={"id": "viewer-report", "title": "Not allowed", "metrics": []},
        headers=headers(viewer),
    )
    assert forbidden.status_code == 403


def test_member_management_restricts_viewer_role_change(app):
    owner = app.test_client()
    member = app.test_client()
    assert register(owner).status_code == 201
    assert register(member, "member@example.com", "Member User").status_code == 201
    owner.post("/api/workspace/members", json={"email": "member@example.com", "role": "editor"}, headers=headers(owner))
    member_id = member.get("/api/session").get_json()["user"]["id"]
    with member.session_transaction() as sess:
        sess["workspace_id"] = owner.get("/api/session").get_json()["user"]["workspaceId"]

    denied = member.patch(
        f"/api/workspace/members/{member_id}",
        json={"role": "admin"},
        headers=headers(member),
    )
    assert denied.status_code == 403


def test_login_requires_csrf_and_throttles_bad_passwords(client):
    assert register(client).status_code == 201
    client.post("/api/auth/logout", headers=headers(client))

    for _ in range(5):
        response = client.post(
            "/api/auth/login",
            json={"email": "owner@example.com", "password": "wrong-password"},
            headers=headers(client),
        )
        assert response.status_code == 401
    locked = client.post(
        "/api/auth/login",
        json={"email": "owner@example.com", "password": "wrong-password"},
        headers=headers(client),
    )
    assert locked.status_code == 429


def test_report_rejects_client_from_another_workspace(app):
    one = app.test_client()
    two = app.test_client()
    register(one)
    register(two, "two@example.com", "Second Workspace")
    client_id = two.post("/api/clients", json={"name": "External"}, headers=headers(two)).get_json()["client"]["id"]
    response = one.post(
        "/api/reports",
        json={"id": "invalid-link", "title": "Cross tenant", "clientId": client_id, "metrics": []},
        headers=headers(one),
    )
    assert response.status_code == 400


def test_production_requires_strong_secret(tmp_path):
    with pytest.raises(RuntimeError, match="at least 32 characters"):
        create_app({
            "TESTING": True,
            "SECRET_KEY": "too-short",
            "DATABASE": str(tmp_path / "prod.sqlite3"),
            "ENVIRONMENT": "production",
        })


def test_health_endpoint(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.get_json()["status"] == "ok"


def test_user_can_switch_to_a_workspace_they_were_added_to(app):
    owner = app.test_client()
    member = app.test_client()
    assert register(owner).status_code == 201
    assert register(member, "joined@example.com", "Joined Member").status_code == 201

    owner_client = owner.post("/api/clients", json={"name": "Owner Workspace Client"}, headers=headers(owner))
    owner_client_id = owner_client.get_json()["client"]["id"]
    added = owner.post(
        "/api/workspace/members",
        json={"email": "joined@example.com", "role": "editor"},
        headers=headers(owner),
    )
    assert added.status_code == 201

    available = member.get("/api/workspaces").get_json()["workspaces"]
    owner_workspace_id = owner.get("/api/session").get_json()["user"]["workspaceId"]
    owner_workspace = next(workspace for workspace in available if workspace["id"] == owner_workspace_id)
    switched = member.post(
        "/api/workspaces/activate",
        json={"workspaceId": owner_workspace["id"]},
        headers=headers(member),
    )
    assert switched.status_code == 200
    assert member.get("/api/session").get_json()["user"]["workspaceId"] == owner_workspace["id"]
    clients = member.get("/api/clients").get_json()["clients"]
    assert any(item["id"] == owner_client_id for item in clients)


def test_workspace_backup_contains_clients_reports_and_can_restore(client):
    assert register(client).status_code == 201
    created_client = client.post(
        "/api/clients",
        json={"name": "Backup Client", "company": "Backup Group", "email": "backup@example.com", "notes": "Backup note"},
        headers=headers(client),
    )
    client_id = created_client.get_json()["client"]["id"]
    report_payload = {
        "id": "backup-report",
        "clientId": client_id,
        "title": "Backup Report",
        "brand": "ReportForge",
        "period": "December 2026",
        "preparedBy": "Owner",
        "summary": "Backup summary",
        "recommendations": "Backup next steps",
        "metrics": [{"label": "Sessions", "value": "1000", "change": "+5%", "notes": "Backup metric"}],
    }
    assert client.post("/api/reports", json=report_payload, headers=headers(client)).status_code == 201

    backup_response = client.get("/api/backup")
    assert backup_response.status_code == 200
    backup = backup_response.get_json()
    assert len(backup["clients"]) == 1
    assert len(backup["reports"]) == 1
    assert backup["reports"][0]["metrics"][0]["label"] == "Sessions"

    restored = client.post("/api/backup/restore", json=backup, headers=headers(client))
    assert restored.status_code == 200
    assert restored.get_json()["restoredClients"] == 1
    assert restored.get_json()["restoredReports"] == 1
    assert len(client.get("/api/clients").get_json()["clients"]) == 2
    assert len(client.get("/api/reports").get_json()["reports"]) == 2


def test_backup_restore_rejects_report_with_missing_client_without_partial_write(client):
    assert register(client).status_code == 201
    bad_backup = {
        "clients": [],
        "reports": [{
            "clientId": "missing-client",
            "title": "Invalid report",
            "metrics": [],
        }],
    }
    response = client.post("/api/backup/restore", json=bad_backup, headers=headers(client))
    assert response.status_code == 400
    assert client.get("/api/reports").get_json()["reports"] == []
    assert client.get("/api/clients").get_json()["clients"] == []


def test_published_report_status_and_audit_permissions(client):
    assert register(client).status_code == 201
    created = client.post(
        "/api/reports",
        json={"id": "published-report", "title": "Published Report", "status": "published", "metrics": []},
        headers=headers(client),
    )
    assert created.status_code == 201
    report = created.get_json()["report"]
    assert report["status"] == "published"
    assert report["publishedAt"] is not None
    events = client.get("/api/audit")
    assert events.status_code == 200
    assert any(item["action"] == "report.created" for item in events.get_json()["events"])


def test_viewer_cannot_read_audit_history(app):
    owner = app.test_client()
    viewer = app.test_client()
    assert register(owner).status_code == 201
    assert register(viewer, "audit-viewer@example.com", "Audit Viewer").status_code == 201
    assert owner.post(
        "/api/workspace/members",
        json={"email": "audit-viewer@example.com", "role": "viewer"},
        headers=headers(owner),
    ).status_code == 201
    owner_workspace_id = owner.get("/api/session").get_json()["user"]["workspaceId"]
    with viewer.session_transaction() as sess:
        sess["workspace_id"] = owner_workspace_id
    assert viewer.get("/api/audit").status_code == 403


def test_security_headers_are_sent(client):
    response = client.get("/health")
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert "Content-Security-Policy" in response.headers
    assert response.headers["X-Frame-Options"] == "DENY"


def test_user_can_change_password_and_login_with_new_password(client):
    assert register(client).status_code == 201
    changed = client.post(
        "/api/auth/password",
        json={"currentPassword": "correct-horse-battery", "newPassword": "a-different-secure-password"},
        headers=headers(client),
    )
    assert changed.status_code == 200
    assert client.post("/api/auth/logout", headers=headers(client)).status_code == 200

    login = client.post(
        "/api/auth/login",
        json={"email": "owner@example.com", "password": "a-different-secure-password"},
        headers=headers(client),
    )
    assert login.status_code == 200


def test_password_change_requires_current_password(client):
    assert register(client).status_code == 201
    response = client.post(
        "/api/auth/password",
        json={"currentPassword": "wrong-password", "newPassword": "a-different-secure-password"},
        headers=headers(client),
    )
    assert response.status_code == 400
    assert "incorrect" in response.get_json()["error"].lower()


def test_editor_can_archive_client_and_admin_can_delete_client(client):
    assert register(client).status_code == 201
    created = client.post(
        "/api/clients",
        json={"name": "Temporary Client", "company": "Demo", "email": "demo@example.com"},
        headers=headers(client),
    )
    client_id = created.get_json()["client"]["id"]
    archived = client.put(
        f"/api/clients/{client_id}",
        json={"name": "Temporary Client", "company": "Demo", "email": "demo@example.com", "isActive": False},
        headers=headers(client),
    )
    assert archived.status_code == 200
    assert archived.get_json()["client"]["isActive"] is False
    deleted = client.delete(f"/api/clients/{client_id}", headers=headers(client))
    assert deleted.status_code == 200
    assert client.get(f"/api/clients/{client_id}").status_code == 404


def test_password_change_invalidates_other_sessions_for_same_account(app):
    owner = app.test_client()
    second_session = app.test_client()
    assert register(owner).status_code == 201

    token = csrf(second_session)
    login = second_session.post(
        "/api/auth/login",
        json={"email": "owner@example.com", "password": "correct-horse-battery"},
        headers={"X-CSRF-Token": token},
    )
    assert login.status_code == 200
    assert second_session.get("/api/session").get_json()["authenticated"] is True

    changed = owner.post(
        "/api/auth/password",
        json={"currentPassword": "correct-horse-battery", "newPassword": "new-password-that-is-long-enough"},
        headers=headers(owner),
    )
    assert changed.status_code == 200
    assert second_session.get("/api/session").get_json()["authenticated"] is False


def test_published_report_share_link_reads_published_content_and_can_be_revoked(client):
    assert register(client).status_code == 201
    payload = {
        "id": "public-report", "title": "Client Monthly Report", "brand": "Studio North",
        "period": "December 2026", "summary": "Public summary", "recommendations": "Public next step",
        "status": "published",
        "metrics": [{"label": "Sessions", "value": "1200", "change": "+8%", "notes": "Approved metric"}],
    }
    assert client.post("/api/reports", json=payload, headers=headers(client)).status_code == 201
    created = client.post(
        "/api/reports/public-report/shares",
        json={"label": "Client copy", "expiryDays": 30},
        headers=headers(client),
    )
    assert created.status_code == 201
    share = created.get_json()["share"]
    token = share["token"]
    assert token and len(token) > 30

    listing = client.get("/api/reports/public-report/shares").get_json()["shares"]
    assert len(listing) == 1
    assert listing[0]["active"] is True
    assert "token" not in listing[0]

    public = client.get("/api/public/reports", headers={"X-Report-Share-Token": token})
    assert public.status_code == 200
    report = public.get_json()["report"]
    assert report["title"] == "Client Monthly Report"
    assert report["metrics"][0]["label"] == "Sessions"
    assert public.headers["Cache-Control"] == "no-store"
    assert public.headers["X-Robots-Tag"] == "noindex, nofollow, noarchive"

    revoked = client.delete(
        f"/api/reports/public-report/shares/{share['id']}",
        headers=headers(client),
    )
    assert revoked.status_code == 200
    assert client.get("/api/public/reports", headers={"X-Report-Share-Token": token}).status_code == 404


def test_draft_report_cannot_be_shared(client):
    assert register(client).status_code == 201
    assert client.post(
        "/api/reports",
        json={"id": "draft-only", "title": "Draft Only", "metrics": []},
        headers=headers(client),
    ).status_code == 201
    response = client.post(
        "/api/reports/draft-only/shares",
        json={"expiryDays": 7},
        headers=headers(client),
    )
    assert response.status_code == 409


def test_share_link_expiry_is_enforced(app):
    owner = app.test_client()
    assert register(owner).status_code == 201
    owner.post(
        "/api/reports",
        json={"id": "expiring-report", "title": "Expiry Report", "status": "published", "metrics": []},
        headers=headers(owner),
    )
    created = owner.post(
        "/api/reports/expiring-report/shares",
        json={"expiryDays": 7},
        headers=headers(owner),
    )
    token = created.get_json()["share"]["token"]

    with app.app_context():
        from flask import current_app
        import sqlite3
        db = sqlite3.connect(current_app.config["DATABASE"])
        db.execute(
            "UPDATE report_shares SET expires_at=? WHERE token_hash=?",
            ("2000-01-01T00:00:00+00:00", __import__("hashlib").sha256(token.encode("utf-8")).hexdigest()),
        )
        db.commit()
        db.close()

    assert owner.get("/api/public/reports", headers={"X-Report-Share-Token": token}).status_code == 410


def test_unpublishing_report_revokes_existing_client_links(client):
    assert register(client).status_code == 201
    assert client.post(
        "/api/reports",
        json={"id": "revoke-on-draft", "title": "Share lifecycle", "status": "published", "metrics": []},
        headers=headers(client),
    ).status_code == 201
    created = client.post(
        "/api/reports/revoke-on-draft/shares",
        json={"expiryDays": 30},
        headers=headers(client),
    )
    token = created.get_json()["share"]["token"]

    updated = client.put(
        "/api/reports/revoke-on-draft",
        json={"id": "revoke-on-draft", "title": "Share lifecycle", "status": "draft", "metrics": []},
        headers=headers(client),
    )
    assert updated.status_code == 200
    assert client.get("/api/public/reports", headers={"X-Report-Share-Token": token}).status_code == 404
    shares = client.get("/api/reports/revoke-on-draft/shares").get_json()["shares"]
    assert shares[0]["active"] is False
    assert shares[0]["revokedAt"] is not None
