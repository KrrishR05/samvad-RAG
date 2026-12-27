"""
Tests for SAMVAD Authentication and Session Management
"""

import uuid
import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def client():
    return TestClient(app)


def test_auth_signup_and_login_flow(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    email = f"researcher.{uuid.uuid4().hex[:8]}@samvad.ai"
    password = "StrongPassword@123"
    name = "Dr. Vikram"
    monkeypatch.setattr(
        "app.api.routes_auth.is_password_leaked_or_weak",
        lambda _password: (False, ""),
    )

    # 1. Signup
    signup_res = client.post(
        "/api/v1/auth/signup",
        json={"name": name, "email": email, "password": password},
    )
    assert signup_res.status_code == 201
    signup_data = signup_res.json()
    assert "token" in signup_data
    assert signup_data["user"]["email"] == email
    assert signup_data["user"]["name"] == name
    assert signup_data["user"]["plan"] == "free"
    token = signup_data["token"]

    # 2. Duplicate signup rejected
    dup_res = client.post(
        "/api/v1/auth/signup",
        json={"name": name, "email": email, "password": password},
    )
    assert dup_res.status_code == 400

    # 3. Verify /me
    me_res = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me_res.status_code == 200
    me_data = me_res.json()
    assert me_data["user"]["email"] == email

    # 4. Login with correct password
    login_res = client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": password},
    )
    assert login_res.status_code == 200
    login_data = login_res.json()
    assert "token" in login_data
    assert login_data["user"]["name"] == name

    # 5. Login with invalid password
    bad_login = client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": "WrongPassword!"},
    )
    assert bad_login.status_code == 401

    # 6. Update profile name succeeds
    patch_res = client.patch(
        "/api/v1/auth/profile",
        json={"name": "Dr. Vikram Sarabhai"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert patch_res.status_code == 200
    patch_data = patch_res.json()
    assert patch_data["user"]["name"] == "Dr. Vikram Sarabhai"
    assert patch_data["user"]["plan"] == "free"

    # 6b. Attempting to set pro plan is rejected (all users are free during upcoming rollout)
    pro_attempt = client.patch(
        "/api/v1/auth/profile",
        json={"plan": "pro"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert pro_attempt.status_code == 400
    assert "upcoming" in pro_attempt.json()["detail"].lower()

    # 7. Logout
    logout_res = client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert logout_res.status_code == 200

    # 8. Token should now be revoked
    revoked_me = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert revoked_me.status_code == 401


def test_auth_google_flow(client: TestClient):
    google_id = "goog_987654321"
    email = "google.user@example.com"
    name = "Ananya Sharma"
    avatar = "https://lh3.googleusercontent.com/a/test-avatar"

    res = client.post(
        "/api/v1/auth/google",
        json={
            "google_id": google_id,
            "email": email,
            "name": name,
            "avatar_url": avatar,
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert "token" in data
    assert data["user"]["email"] == email
    assert data["user"]["provider"] == "google"
    assert data["user"]["google_id"] == google_id
    assert data["user"]["avatar_url"] == avatar

    # Subsequent login with same Google account preserves/updates account
    token = data["token"]
    me_res = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me_res.status_code == 200
    assert me_res.json()["user"]["name"] == name


def test_pro_waitlist_registration_and_status(client: TestClient):
    test_email = f"waitlist.{uuid.uuid4().hex[:8]}@samvad.ai"

    # 1. Initially not on waitlist
    status_before = client.get(f"/api/v1/auth/waitlist/status?email={test_email}")
    assert status_before.status_code == 200
    assert status_before.json()["on_waitlist"] is False

    # 2. Join waitlist
    join_res = client.post(
        "/api/v1/auth/waitlist",
        json={"email": test_email, "name": "Dr. C.V. Raman"},
    )
    assert join_res.status_code == 200
    join_data = join_res.json()
    assert join_data["status"] == "joined"
    assert join_data["email"] == test_email
    assert join_data["position"] >= 1
    assert "SAMVAD Pro waitlist" in join_data["message"]

    # 3. Check status is now on waitlist
    status_after = client.get(f"/api/v1/auth/waitlist/status?email={test_email}")
    assert status_after.status_code == 200
    assert status_after.json()["on_waitlist"] is True
    assert status_after.json()["position"] == join_data["position"]

    # 4. Duplicate join returns already_joined idempotently
    dup_join = client.post(
        "/api/v1/auth/waitlist",
        json={"email": test_email, "name": "Dr. C.V. Raman"},
    )
    assert dup_join.status_code == 200
    assert dup_join.json()["status"] == "already_joined"


def test_password_change_strict_and_delete_uses_updated_password(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
):
    from app.core.auth_store import AuthStore, get_auth_store
    from app.core.config import get_settings
    from app.db.connection import DatabaseManager

    settings = get_settings().model_copy(
        update={
            "require_email_verification": False,
            "check_leaked_passwords": False,
        }
    )
    monkeypatch.setattr("app.api.routes_auth.get_settings", lambda: settings)

    isolated_store = AuthStore(db=DatabaseManager(sqlite_db_path=tmp_path / "test_pw.db"))
    app.dependency_overrides[get_auth_store] = lambda: isolated_store
    sent_events: list[tuple[str, str, str | None]] = []
    monkeypatch.setattr(
        "app.api.routes_auth.send_password_changed_email",
        lambda to_email, name=None, via_reset=False: sent_events.append(("password_changed", to_email, name)) or True,
    )
    monkeypatch.setattr(
        "app.api.routes_auth.send_account_deleted_email",
        lambda to_email, name=None: sent_events.append(("account_deleted", to_email, name)) or True,
    )
    client = TestClient(app)
    try:
        email = f"pwtest.{uuid.uuid4().hex[:8]}@samvad.ai"
        old_pw = "InitialPass#2026"
        new_pw = "UpdatedStrong#99"

        # 1. Sign up & create a second session (simulating another device)
        signup_res = client.post(
            "/api/v1/auth/signup",
            json={"name": "Password Tester", "email": email, "password": old_pw},
        )
        assert signup_res.status_code == 201
        token_primary = signup_res.json()["token"]

        other_login = client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": old_pw},
        )
        assert other_login.status_code == 200
        token_other = other_login.json()["token"]

        auth_headers = {"Authorization": f"Bearer {token_primary}"}

        # 1b. Step 1 verify-password endpoint: wrong -> 403, right -> 200
        assert (
            client.post(
                "/api/v1/auth/verify-password",
                json={"current_password": "WrongPassword#1"},
                headers=auth_headers,
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/v1/auth/verify-password",
                json={"current_password": old_pw},
                headers=auth_headers,
            ).status_code
            == 200
        )

        # 2. Changing without current_password -> 400
        no_curr = client.post(
            "/api/v1/auth/password",
            json={"new_password": new_pw, "confirm_password": new_pw},
            headers=auth_headers,
        )
        assert no_curr.status_code == 400

        # 3. Changing with wrong current_password -> 403
        wrong_curr = client.post(
            "/api/v1/auth/password",
            json={
                "current_password": "WrongPassword#1",
                "new_password": new_pw,
                "confirm_password": new_pw,
            },
            headers=auth_headers,
        )
        assert wrong_curr.status_code == 403

        # 4. Changing to identical password -> 400
        same_pw = client.post(
            "/api/v1/auth/password",
            json={
                "current_password": old_pw,
                "new_password": old_pw,
                "confirm_password": old_pw,
            },
            headers=auth_headers,
        )
        assert same_pw.status_code == 400

        # 5. Mismatched confirm_password -> 400
        mismatch_pw = client.post(
            "/api/v1/auth/password",
            json={
                "current_password": old_pw,
                "new_password": new_pw,
                "confirm_password": "DifferentConfirm#1",
            },
            headers=auth_headers,
        )
        assert mismatch_pw.status_code == 400

        # 6. Valid password change -> 200
        change_res = client.post(
            "/api/v1/auth/password",
            json={
                "current_password": old_pw,
                "new_password": new_pw,
                "confirm_password": new_pw,
            },
            headers=auth_headers,
        )
        assert change_res.status_code == 200
        assert change_res.json()["user"]["has_password"] is True
        assert ("password_changed", email, "Password Tester") in sent_events

        # Current session stays valid; other device session is revoked
        assert client.get("/api/v1/auth/me", headers=auth_headers).status_code == 200
        assert (
            client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token_other}"}).status_code
            == 401
        )

        # 7. Old password no longer works for login
        assert client.post("/api/v1/auth/login", json={"email": email, "password": old_pw}).status_code == 401
        # New password works for login
        assert client.post("/api/v1/auth/login", json={"email": email, "password": new_pw}).status_code == 200

        # 8. Delete account with OLD password -> 403 rejected, account still intact
        del_old = client.request(
            "DELETE",
            "/api/v1/auth/account",
            json={"password": old_pw},
            headers=auth_headers,
        )
        assert del_old.status_code == 403
        assert client.get("/api/v1/auth/me", headers=auth_headers).status_code == 200
        assert ("account_deleted", email, "Password Tester") not in sent_events

        # 9. Delete account with NEW updated password -> 200 permanently deleted
        del_new = client.request(
            "DELETE",
            "/api/v1/auth/account",
            json={"password": new_pw},
            headers=auth_headers,
        )
        assert del_new.status_code == 200
        assert client.get("/api/v1/auth/me", headers=auth_headers).status_code == 401
        assert ("account_deleted", email, "Password Tester") in sent_events
    finally:
        app.dependency_overrides.pop(get_auth_store, None)
