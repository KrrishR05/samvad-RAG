"""
SAMVAD Authentication & User Session Store

Provides SQLite-backed persistence for user accounts, credentials,
OAuth profiles (Google), and active user sessions.
Uses standard library hashlib + secrets + hmac for cryptographically
secure password hashing (PBKDF2-HMAC-SHA256) and signed session tokens.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any, Generator, Optional, Union

from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.core.logging import get_logger
from app.db.connection import DBConnectionWrapper, DatabaseManager, get_db
from app.db.schema import init_database_tables

logger = get_logger("core.auth_store")


class UserRecord(BaseModel):
    id: str
    email: str
    name: str
    provider: str = "email"  # "email" or "google"
    google_id: Optional[str] = None
    avatar_url: Optional[str] = None
    plan: str = "free"  # "free" or "pro"
    has_password: bool = False
    created_at: str
    updated_at: str


class AuthStore:
    """Manages PostgreSQL and SQLite storage for users and user session tokens."""

    def __init__(
        self,
        db_path: Optional[Path] = None,
        db: Optional[DatabaseManager] = None,
    ) -> None:
        if db is not None:
            self.db = db
        elif db_path is not None and not get_settings().database_url:
            self.db = DatabaseManager(sqlite_db_path=db_path)
        else:
            self.db = get_db()
        self.db_path = self.db.sqlite_db_path
        self._token_cache: dict[str, tuple[float, UserRecord]] = {}
        self._init_db()

    @contextmanager
    def _get_connection(self) -> Generator[DBConnectionWrapper, None, None]:
        with self.db.connection() as conn:
            yield conn

    def _init_db(self) -> None:
        init_database_tables(self.db)

        # Seed default demo user only in local development (never in production)
        if get_settings().environment.value != "development":
            return

        with self._get_connection() as conn:
            row = conn.execute("SELECT COUNT(*) as cnt FROM users").fetchone()
            count = row["cnt"] if isinstance(row, dict) or hasattr(row, "__getitem__") else row[0]
            if count == 0:
                now = datetime.now(timezone.utc).isoformat()
                salt = secrets.token_hex(16)
                default_hash = self.hash_password("Samvad@2026", salt)
                conn.execute(
                    """
                    INSERT INTO users (id, email, name, password_hash, salt, provider, avatar_url, plan, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        "usr_samvad_default",
                        "demo@samvad.ai",
                        "Demo Researcher",
                        default_hash,
                        salt,
                        "email",
                        None,
                        "free",
                        now,
                        now,
                    ),
                )
                conn.commit()

    @staticmethod
    def hash_password(password: str, salt: str) -> str:
        """Derive strong password hash using PBKDF2-HMAC-SHA256 with 100,000 rounds."""
        dk = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            salt.encode("utf-8"),
            100000,
        )
        return dk.hex()

    def create_user_with_password(
        self,
        *,
        email: str,
        password: str,
        name: str,
        plan: str = "free",
        email_verified: bool = True,
        verification_token: Optional[str] = None,
    ) -> UserRecord:
        normalized_email = email.strip().lower()
        salt = secrets.token_hex(16)
        pw_hash = self.hash_password(password, salt)
        user_id = f"usr_{uuid.uuid4().hex[:12]}"
        now = datetime.now(timezone.utc).isoformat()
        verified_flag = 1 if email_verified else 0

        with self._get_connection() as conn:
            conn.execute(
                """
                INSERT INTO users (id, email, name, password_hash, salt, provider, plan, email_verified, verification_token, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 'email', ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    normalized_email,
                    name.strip(),
                    pw_hash,
                    salt,
                    plan,
                    verified_flag,
                    verification_token,
                    now,
                    now,
                ),
            )
            conn.commit()

        return UserRecord(
            id=user_id,
            email=normalized_email,
            name=name.strip(),
            provider="email",
            plan=plan,
            has_password=True,
            created_at=now,
            updated_at=now,
        )

    def is_email_verified(self, user_id: str) -> bool:
        with self._get_connection() as conn:
            row = conn.execute(
                "SELECT email_verified FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if not row:
                return False
            val = row["email_verified"] if isinstance(row, dict) or hasattr(row, "keys") else row[0]
            return bool(val if val is not None else 1)

    def verify_email_token(self, token: str) -> Optional[UserRecord]:
        cleaned = (token or "").strip()
        if not cleaned:
            return None
        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE verification_token = ?",
                (cleaned,),
            ).fetchone()
            if not row:
                return None
            user_id = row["id"]
            conn.execute(
                """
                UPDATE users
                SET email_verified = 1, verification_token = NULL, updated_at = ?
                WHERE id = ?
                """,
                (now, user_id),
            )
            conn.commit()
        return self.get_user_by_id(user_id)

    def create_password_reset_token(
        self,
        email: str,
        ttl_minutes: int = 30,
    ) -> Optional[tuple[UserRecord, str]]:
        """Generate a single-use, expiring password reset token (stores SHA-256 hash only)."""
        normalized = email.strip().lower()
        raw_token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        expires_at = (datetime.now(timezone.utc) + timedelta(minutes=ttl_minutes)).isoformat()
        now = datetime.now(timezone.utc).isoformat()

        with self._get_connection() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ?", (normalized,)).fetchone()
            if not row:
                return None
            user_id = row["id"]
            conn.execute(
                """
                UPDATE users
                SET reset_token_hash = ?, reset_token_expires_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (token_hash, expires_at, now, user_id),
            )
            conn.commit()
            return self._row_to_user(row), raw_token

    def reset_password_with_token(self, raw_token: str, new_password: str) -> Optional[UserRecord]:
        """Verify unexpired reset token, set new password, clear token, and revoke old sessions."""
        cleaned = (raw_token or "").strip()
        if not cleaned:
            return None
        token_hash = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()
        now_dt = datetime.now(timezone.utc)
        now_iso = now_dt.isoformat()

        with self._get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE reset_token_hash = ?",
                (token_hash,),
            ).fetchone()
            if not row:
                return None
            expires_raw = row["reset_token_expires_at"]
            if not expires_raw:
                return None
            try:
                expires_dt = datetime.fromisoformat(str(expires_raw))
                if expires_dt.tzinfo is None:
                    expires_dt = expires_dt.replace(tzinfo=timezone.utc)
            except ValueError:
                return None
            if expires_dt <= now_dt:
                return None

            user_id = row["id"]
            salt = secrets.token_hex(16)
            pw_hash = self.hash_password(new_password, salt)
            conn.execute(
                """
                UPDATE users
                SET password_hash = ?, salt = ?, reset_token_hash = NULL, reset_token_expires_at = NULL, updated_at = ?
                WHERE id = ?
                """,
                (pw_hash, salt, now_iso, user_id),
            )
            # Revoke all active sessions so compromised sessions cannot persist after password reset
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            conn.commit()

        for tok, (_, rec) in list(self._token_cache.items()):
            if rec.id == user_id:
                self._token_cache.pop(tok, None)

        return self.get_user_by_id(user_id)

    def create_or_update_google_user(
        self,
        *,
        google_id: str,
        email: str,
        name: str,
        avatar_url: Optional[str] = None,
    ) -> UserRecord:
        normalized_email = email.strip().lower()
        now = datetime.now(timezone.utc).isoformat()

        with self._get_connection() as conn:
            # Check if user with this google_id or email exists
            row = conn.execute(
                "SELECT * FROM users WHERE google_id = ? OR email = ?",
                (google_id, normalized_email),
            ).fetchone()

            if row:
                user_id = row["id"]
                conn.execute(
                    """
                    UPDATE users
                    SET google_id = ?, name = ?, avatar_url = COALESCE(?, avatar_url), updated_at = ?
                    WHERE id = ?
                    """,
                    (google_id, name.strip() or row["name"], avatar_url, now, user_id),
                )
                conn.commit()
                return self.get_user_by_id(user_id)  # type: ignore

            # New user via Google
            user_id = f"usr_{uuid.uuid4().hex[:12]}"
            conn.execute(
                """
                INSERT INTO users (id, email, name, provider, google_id, avatar_url, plan, created_at, updated_at)
                VALUES (?, ?, ?, 'google', ?, ?, 'free', ?, ?)
                """,
                (user_id, normalized_email, name.strip() or "Google User", google_id, avatar_url, now, now),
            )
            conn.commit()

        return UserRecord(
            id=user_id,
            email=normalized_email,
            name=name.strip(),
            provider="google",
            google_id=google_id,
            avatar_url=avatar_url,
            plan="free",
            has_password=False,
            created_at=now,
            updated_at=now,
        )

    @staticmethod
    def _row_to_user(row: Any) -> UserRecord:
        has_pw = bool(row["password_hash"] and row["salt"])
        return UserRecord(
            id=row["id"],
            email=row["email"],
            name=row["name"],
            provider=row["provider"],
            google_id=row["google_id"],
            avatar_url=row["avatar_url"],
            plan=row["plan"],
            has_password=has_pw,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def user_has_password(self, user_id: str) -> bool:
        with self._get_connection() as conn:
            row = conn.execute(
                "SELECT password_hash, salt FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            return bool(row and row["password_hash"] and row["salt"])

    def verify_user_password(self, user_id: str, password: str) -> bool:
        if not password:
            return False
        with self._get_connection() as conn:
            row = conn.execute(
                "SELECT password_hash, salt FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if not row or not row["password_hash"] or not row["salt"]:
                return False
            computed_hash = self.hash_password(password, row["salt"])
            return hmac.compare_digest(computed_hash, row["password_hash"])

    def set_user_password(
        self,
        user_id: str,
        new_password: str,
        *,
        keep_session_token: Optional[str] = None,
    ) -> Optional[UserRecord]:
        salt = secrets.token_hex(16)
        pw_hash = self.hash_password(new_password, salt)
        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            cursor = conn.execute(
                """
                UPDATE users
                SET password_hash = ?, salt = ?, reset_token_hash = NULL, reset_token_expires_at = NULL, updated_at = ?
                WHERE id = ?
                """,
                (pw_hash, salt, now, user_id),
            )
            if cursor.rowcount == 0:
                conn.commit()
                return None

            # Invalidate other active sessions (keep only the caller's active session if provided)
            if keep_session_token:
                conn.execute(
                    "DELETE FROM sessions WHERE user_id = ? AND token != ?",
                    (user_id, keep_session_token),
                )
            else:
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            conn.commit()

        for tok, (_, rec) in list(self._token_cache.items()):
            if rec.id == user_id:
                self._token_cache.pop(tok, None)

        return self.get_user_by_id(user_id)

    def verify_credentials(self, email: str, password: str) -> Optional[UserRecord]:
        normalized_email = email.strip().lower()
        with self._get_connection() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE email = ?",
                (normalized_email,),
            ).fetchone()

            if not row or not row["password_hash"] or not row["salt"]:
                return None

            computed_hash = self.hash_password(password, row["salt"])
            if hmac.compare_digest(computed_hash, row["password_hash"]):
                return self._row_to_user(row)
        return None

    def get_user_by_id(self, user_id: str) -> Optional[UserRecord]:
        with self._get_connection() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            if row:
                return self._row_to_user(row)
        return None

    def get_user_by_email(self, email: str) -> Optional[UserRecord]:
        with self._get_connection() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ?", (email.strip().lower(),)).fetchone()
            if row:
                return self._row_to_user(row)
        return None

    def update_user_profile(
        self,
        user_id: str,
        *,
        name: Optional[str] = None,
        plan: Optional[str] = None,
        avatar_url: Optional[str] = None,
    ) -> Optional[UserRecord]:
        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            if not row:
                return None

            new_name = name.strip() if name is not None else row["name"]
            new_plan = plan.strip() if plan is not None else row["plan"]
            new_avatar = avatar_url if avatar_url is not None else row["avatar_url"]

            conn.execute(
                """
                UPDATE users
                SET name = ?, plan = ?, avatar_url = ?, updated_at = ?
                WHERE id = ?
                """,
                (new_name, new_plan, new_avatar, now, user_id),
            )
            conn.commit()

        return self.get_user_by_id(user_id)

    # ─── Session Management ───

    def create_session(self, user_id: str, days_valid: Optional[int] = None) -> str:
        ttl_days = days_valid if days_valid is not None else get_settings().session_max_age_days
        token = f"samvad_tok_{secrets.token_urlsafe(32)}"
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()
        expires_at = (now + timedelta(days=ttl_days)).isoformat()

        with self._get_connection() as conn:
            # Automatically prune expired sessions on new sign-in
            conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_iso,))
            conn.execute(
                """
                INSERT INTO sessions (token, user_id, created_at, expires_at)
                VALUES (?, ?, ?, ?)
                """,
                (token, user_id, now_iso, expires_at),
            )
            conn.commit()

        return token

    def get_user_from_token(self, token: str) -> Optional[UserRecord]:
        now_ts = time.monotonic()
        cached = self._token_cache.get(token)
        if cached and cached[0] > now_ts:
            return cached[1]

        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            row = conn.execute(
                """
                SELECT u.* FROM users u
                JOIN sessions s ON u.id = s.user_id
                WHERE s.token = ? AND s.expires_at > ?
                """,
                (token, now),
            ).fetchone()

            if row:
                record = self._row_to_user(row)
                self._token_cache[token] = (now_ts + 60.0, record)
                return record
        return None

    def revoke_session(self, token: str) -> bool:
        self._token_cache.pop(token, None)
        with self._get_connection() as conn:
            cursor = conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            conn.commit()
            return cursor.rowcount > 0

    def delete_user_account(self, user_id: str) -> bool:
        """Permanently delete a user, their sessions, documents, chunks, and shared links."""
        # Purge cached session tokens belonging to this user
        for tok, (_, rec) in list(self._token_cache.items()):
            if rec.id == user_id:
                self._token_cache.pop(tok, None)

        with self._get_connection() as conn:
            # Remove chunks & documents scoped to user.
            # Use SAVEPOINTs on PostgreSQL so an optional cleanup error never aborts the transaction.
            cleanup_stmts = (
                ("sp_chunks", "DELETE FROM chunks WHERE user_id = ?"),
                ("sp_documents", "DELETE FROM documents WHERE user_id = ?"),
                ("sp_analytics", "DELETE FROM analytics_records WHERE user_id = ?"),
                ("sp_shared", "DELETE FROM shared_sessions WHERE created_by = ?"),
                ("sp_sessions", "DELETE FROM sessions WHERE user_id = ?"),
            )
            for sp_name, stmt in cleanup_stmts:
                if conn.is_postgres:
                    try:
                        conn.execute(f"SAVEPOINT {sp_name}")
                        conn.execute(stmt, (user_id,))
                        conn.execute(f"RELEASE SAVEPOINT {sp_name}")
                    except Exception as exc:
                        conn.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
                        conn.execute(f"RELEASE SAVEPOINT {sp_name}")
                        logger.warning("Account deletion cleanup skipped for '%s': %s", stmt, exc)
                else:
                    try:
                        conn.execute(stmt, (user_id,))
                    except Exception as exc:
                        logger.warning("Account deletion cleanup skipped for '%s': %s", stmt, exc)
            cursor = conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
            conn.commit()
            deleted = cursor.rowcount > 0

        if deleted:
            try:
                from app.analytics.metrics import get_metrics_store
                get_metrics_store().delete_for_user(user_id)
            except Exception as exc:
                logger.warning("Failed to purge in-memory analytics for deleted user '%s': %s", user_id, exc)
        return deleted

    # ─── Pro Plan Early Access Waitlist ───

    def add_to_waitlist(
        self,
        email: str,
        name: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> dict[str, Any]:
        normalized = email.strip().lower()
        now = datetime.now(timezone.utc).isoformat()
        with self._get_connection() as conn:
            row = conn.execute("SELECT * FROM pro_waitlist WHERE email = ?", (normalized,)).fetchone()
            if row:
                count_row = conn.execute(
                    "SELECT COUNT(*) as count FROM pro_waitlist WHERE created_at <= ?",
                    (row["created_at"],),
                ).fetchone()
                pos = count_row["count"] if isinstance(count_row, dict) else count_row[0]
                return {
                    "id": row["id"],
                    "email": row["email"],
                    "name": row["name"],
                    "created_at": row["created_at"],
                    "already_joined": True,
                    "position": pos,
                }

            waitlist_id = f"wtl_{uuid.uuid4().hex[:12]}"
            conn.execute(
                """
                INSERT INTO pro_waitlist (id, email, name, user_id, created_at, notified)
                VALUES (?, ?, ?, ?, ?, 0)
                """,
                (waitlist_id, normalized, name.strip() if name else None, user_id, now),
            )
            conn.commit()
            count_row = conn.execute("SELECT COUNT(*) as count FROM pro_waitlist").fetchone()
            pos = count_row["count"] if isinstance(count_row, dict) else count_row[0]

            return {
                "id": waitlist_id,
                "email": normalized,
                "name": name.strip() if name else None,
                "created_at": now,
                "already_joined": False,
                "position": pos,
            }

    def is_on_waitlist(self, email: str) -> bool:
        with self._get_connection() as conn:
            row = conn.execute(
                "SELECT 1 FROM pro_waitlist WHERE email = ?",
                (email.strip().lower(),),
            ).fetchone()
            return row is not None

    def remove_from_waitlist(self, email: str) -> bool:
        """Remove an email address from the Pro waitlist (one-click unsubscribe)."""
        with self._get_connection() as conn:
            cursor = conn.execute(
                "DELETE FROM pro_waitlist WHERE email = ?",
                (email.strip().lower(),),
            )
            conn.commit()
            return cursor.rowcount > 0

    def get_waitlist_count(self) -> int:
        with self._get_connection() as conn:
            count_row = conn.execute("SELECT COUNT(*) as count FROM pro_waitlist").fetchone()
            return count_row["count"] if isinstance(count_row, dict) else count_row[0]

    def list_waitlist(self) -> list[dict[str, Any]]:
        """Return all SAMVAD Pro waitlist entries ordered chronologically."""
        with self._get_connection() as conn:
            rows = conn.execute(
                "SELECT id, email, name, user_id, created_at, notified FROM pro_waitlist ORDER BY created_at ASC"
            ).fetchall()
            entries: list[dict[str, Any]] = []
            for idx, row in enumerate(rows, start=1):
                entries.append(
                    {
                        "position": idx,
                        "id": row["id"],
                        "email": row["email"],
                        "name": row["name"],
                        "user_id": row["user_id"],
                        "created_at": row["created_at"],
                        "notified": bool(row["notified"]),
                    }
                )
            return entries


_auth_store: Optional[AuthStore] = None


def get_auth_store() -> AuthStore:
    global _auth_store
    if _auth_store is None:
        _auth_store = AuthStore()
    return _auth_store
