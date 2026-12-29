"""
SAMVAD API — Authentication & User Profile Routes

Provides production-grade authentication:
- Email/Password Signup & Login
- Google OAuth (Google Identity Services ID Token / Profile)
- Session verification (GET /auth/me)
- Profile management & Plan upgrades (PATCH /auth/profile)
- Session Logout (POST /auth/logout)
"""

from __future__ import annotations

import base64
import csv
import hmac
import io
import json
import secrets
import time
from collections import defaultdict
from typing import Optional

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import HTMLResponse

from app.core.auth_store import AuthStore, UserRecord, get_auth_store
from app.core.config import get_settings
from app.core.mailer import (
    send_account_deleted_email,
    send_password_changed_email,
    send_password_reset_email,
    send_verification_email,
    send_waitlist_confirmation_email,
    send_welcome_email,
    verify_unsubscribe_token,
)
from app.core.password_security import get_signup_guard, is_password_leaked_or_weak
from app.schemas.auth import (
    AuthResponse,
    DeleteAccountRequest,
    EmailVerifyRequest,
    ForgotPasswordRequest,
    GoogleAuthRequest,
    LoginRequest,
    ProfileUpdateRequest,
    ResetPasswordRequest,
    SetPasswordRequest,
    SignupRequest,
    StatusMessageResponse,
    UserDTO,
    UserResponse,
    VerifyPasswordRequest,
    WaitlistRequest,
    WaitlistResponse,
    WaitlistStatusResponse,
)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


def _extract_bearer_token(authorization: Optional[str] = Header(None)) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or malformed Authorization header. Expected 'Bearer <token>'.",
        )
    return authorization[7:].strip()


def get_current_user(
    token: str = Depends(_extract_bearer_token),
    store: AuthStore = Depends(get_auth_store),
) -> UserRecord:
    user = store.get_user_from_token(token)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired or invalid. Please sign in again.",
        )
    return user


def _to_user_dto(record: UserRecord) -> UserDTO:
    return UserDTO(
        id=record.id,
        email=record.email,
        name=record.name,
        provider=record.provider,
        google_id=record.google_id,
        avatar_url=record.avatar_url,
        plan=record.plan,
        has_password=record.has_password,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


@router.post(
    "/signup",
    response_model=AuthResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Register a new user account with email and password",
)
async def signup(
    request: Request,
    payload: SignupRequest,
    background_tasks: BackgroundTasks,
    store: AuthStore = Depends(get_auth_store),
) -> AuthResponse:
    settings = get_settings()
    client_ip = request.client.host if request.client else "unknown"
    get_signup_guard().check_and_record(client_ip, settings=settings)

    if len(payload.password) < settings.min_password_length:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Password must be at least {settings.min_password_length} characters long.",
        )

    if settings.check_leaked_passwords:
        is_bad, reason = is_password_leaked_or_weak(payload.password)
        if is_bad:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=reason,
            )

    existing = store.get_user_by_email(str(payload.email))
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An account with this email address already exists. Please log in.",
        )

    verify_token = secrets.token_urlsafe(24) if settings.require_email_verification else None
    user = store.create_user_with_password(
        email=str(payload.email),
        password=payload.password,
        name=payload.name,
        email_verified=not settings.require_email_verification,
        verification_token=verify_token,
    )
    if settings.require_email_verification and verify_token:
        background_tasks.add_task(
            send_verification_email,
            to_email=user.email,
            verification_token=verify_token,
            name=user.name,
        )
        return AuthResponse(
            token="",
            user=_to_user_dto(user),
            message="Account created! Please check your email to verify your address before logging in.",
        )

    background_tasks.add_task(send_welcome_email, to_email=user.email, name=user.name)
    token = store.create_session(user.id)
    return AuthResponse(
        token=token,
        user=_to_user_dto(user),
        message="Account created successfully. Welcome to SAMVAD!",
    )


@router.post(
    "/verify-email",
    response_model=AuthResponse,
    summary="Confirm a new user's email address, sign them in, and send welcome email",
)
async def verify_email(
    payload: EmailVerifyRequest,
    background_tasks: BackgroundTasks,
    store: AuthStore = Depends(get_auth_store),
) -> AuthResponse:
    user = store.verify_email_token(payload.token)
    if not user or not store.is_email_verified(user.id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired email verification token.",
        )
    token = store.create_session(user.id)
    # Welcome email is sent strictly after email verification succeeds and session is issued
    background_tasks.add_task(send_welcome_email, to_email=user.email, name=user.name)
    return AuthResponse(
        token=token,
        user=_to_user_dto(user),
        message=f"Email verified for {user.email}. You are now signed in!",
    )


@router.get(
    "/verify-email",
    response_model=StatusMessageResponse,
    summary="Confirm a new user's email address via query token link",
)
async def verify_email_get(
    token: str,
    background_tasks: BackgroundTasks,
    store: AuthStore = Depends(get_auth_store),
) -> StatusMessageResponse:
    user = store.verify_email_token(token)
    if not user or not store.is_email_verified(user.id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired email verification token.",
        )
    background_tasks.add_task(send_welcome_email, to_email=user.email, name=user.name)
    return StatusMessageResponse(message=f"Email verified for {user.email}. You can now log in.")


@router.post(
    "/forgot-password",
    response_model=StatusMessageResponse,
    summary="Send a single-use, 30-minute expiring password reset link",
)
async def forgot_password(
    payload: ForgotPasswordRequest,
    background_tasks: BackgroundTasks,
    store: AuthStore = Depends(get_auth_store),
) -> StatusMessageResponse:
    created = store.create_password_reset_token(str(payload.email), ttl_minutes=30)
    if created:
        user, raw_token = created
        background_tasks.add_task(
            send_password_reset_email,
            to_email=user.email,
            reset_token=raw_token,
            name=user.name,
            ttl_minutes=30,
        )
    # Generic response prevents email enumeration
    return StatusMessageResponse(
        message="If an account exists for that email, a password reset link has been sent (expires in 30 minutes)."
    )


@router.post(
    "/reset-password",
    response_model=StatusMessageResponse,
    summary="Reset password using a valid, unexpired single-use reset token",
)
async def reset_password(
    payload: ResetPasswordRequest,
    background_tasks: BackgroundTasks,
    store: AuthStore = Depends(get_auth_store),
) -> StatusMessageResponse:
    settings = get_settings()
    if len(payload.new_password) < settings.min_password_length:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Password must be at least {settings.min_password_length} characters long.",
        )

    if settings.check_leaked_passwords:
        is_bad, reason = is_password_leaked_or_weak(payload.new_password)
        if is_bad:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=reason,
            )

    updated = store.reset_password_with_token(payload.token, payload.new_password)
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired password reset link. Please request a new one.",
        )
    background_tasks.add_task(
        send_password_changed_email,
        to_email=updated.email,
        name=updated.name,
        via_reset=True,
    )
    return StatusMessageResponse(message="Password updated successfully. You can now sign in with your new password.")


@router.post(
    "/login",
    response_model=AuthResponse,
    summary="Authenticate existing user with email and password",
)
async def login(payload: LoginRequest, store: AuthStore = Depends(get_auth_store)) -> AuthResponse:
    user = store.verify_credentials(str(payload.email), payload.password)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password. Please verify your credentials.",
        )

    if get_settings().require_email_verification and not store.is_email_verified(user.id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Please confirm your email address before logging in.",
        )

    token = store.create_session(user.id)
    return AuthResponse(
        token=token,
        user=_to_user_dto(user),
        message=f"Welcome back, {user.name}!",
    )


@router.post(
    "/google",
    response_model=AuthResponse,
    summary="Authenticate with Google (Google Identity Services ID Token)",
)
async def google_auth(
    payload: GoogleAuthRequest,
    background_tasks: BackgroundTasks,
    store: AuthStore = Depends(get_auth_store),
) -> AuthResponse:
    settings = get_settings()
    is_prod = settings.environment.value == "production"

    google_id = payload.google_id
    email = str(payload.email) if payload.email else None
    name = payload.name
    avatar_url = payload.avatar_url

    # Verify real Google ID token server-side whenever provided (required in production or when GOOGLE_CLIENT_ID is set)
    if payload.credential:
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                res = await client.get(
                    "https://oauth2.googleapis.com/tokeninfo",
                    params={"id_token": payload.credential},
                )
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Unable to verify Google sign-in token right now. Please try again.",
            ) from exc

        if res.status_code != 200:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired Google sign-in token.",
            )

        claims = res.json()
        if settings.google_client_id and claims.get("aud") != settings.google_client_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Google token audience does not match this application.",
            )
        if str(claims.get("email_verified", "")).lower() != "true":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Google account email is not verified.",
            )

        google_id = claims.get("sub")
        email = claims.get("email")
        name = claims.get("name") or (email.split("@")[0] if email else "Google User")
        avatar_url = claims.get("picture")
    elif is_prod or settings.google_client_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="A verified Google ID token is required for Google sign-in.",
        )

    if not google_id or not email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Incomplete Google authentication payload: both google_id and email are required.",
        )

    is_new_google_user = store.get_user_by_email(email) is None
    user = store.create_or_update_google_user(
        google_id=google_id,
        email=email,
        name=name or "Google User",
        avatar_url=avatar_url,
    )
    if is_new_google_user:
        background_tasks.add_task(send_welcome_email, to_email=user.email, name=user.name)
    token = store.create_session(user.id)
    return AuthResponse(
        token=token,
        user=_to_user_dto(user),
        message=f"Signed in with Google as {user.name}.",
    )


@router.get(
    "/me",
    response_model=UserResponse,
    summary="Get current authenticated user profile",
)
async def get_me(user: UserRecord = Depends(get_current_user)) -> UserResponse:
    return UserResponse(user=_to_user_dto(user))


@router.patch(
    "/profile",
    response_model=UserResponse,
    summary="Update user profile settings (name, avatar, subscription plan)",
)
async def update_profile(
    payload: ProfileUpdateRequest,
    user: UserRecord = Depends(get_current_user),
    store: AuthStore = Depends(get_auth_store),
) -> UserResponse:
    if payload.plan and payload.plan.lower() != "free":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="SAMVAD Pro subscriptions are upcoming and not yet active. All accounts are currently on the Free tier.",
        )

    updated = store.update_user_profile(
        user_id=user.id,
        name=payload.name,
        plan="free",
        avatar_url=payload.avatar_url,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="User not found.")
    return UserResponse(user=_to_user_dto(updated))


@router.post(
    "/logout",
    response_model=StatusMessageResponse,
    summary="Revoke active user session",
)
async def logout(
    token: str = Depends(_extract_bearer_token),
    store: AuthStore = Depends(get_auth_store),
) -> StatusMessageResponse:
    store.revoke_session(token)
    return StatusMessageResponse(message="Logged out successfully.")


_PW_VERIFY_BUCKET: dict[str, list[float]] = defaultdict(list)
_PW_VERIFY_MAX_PER_10MIN = 10


@router.post(
    "/verify-password",
    response_model=StatusMessageResponse,
    summary="Verify the authenticated user's current password before allowing a password change",
)
async def verify_current_password(
    payload: VerifyPasswordRequest,
    user: UserRecord = Depends(get_current_user),
    store: AuthStore = Depends(get_auth_store),
) -> StatusMessageResponse:
    now = time.time()
    cutoff = now - 600.0
    history = [ts for ts in _PW_VERIFY_BUCKET[user.id] if ts > cutoff]
    if len(history) >= _PW_VERIFY_MAX_PER_10MIN:
        _PW_VERIFY_BUCKET[user.id] = history
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many password verification attempts. Please wait a few minutes and try again.",
        )

    if not store.user_has_password(user.id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No password is set for this account yet.",
        )

    if not store.verify_user_password(user.id, payload.current_password):
        history.append(now)
        _PW_VERIFY_BUCKET[user.id] = history
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Current password is incorrect. Please try again.",
        )

    _PW_VERIFY_BUCKET.pop(user.id, None)
    return StatusMessageResponse(message="Current password verified.")


@router.post(
    "/password",
    response_model=UserResponse,
    summary="Set or change the authenticated user's account password",
)
async def set_or_change_password(
    payload: SetPasswordRequest,
    background_tasks: BackgroundTasks,
    user: UserRecord = Depends(get_current_user),
    token: str = Depends(_extract_bearer_token),
    store: AuthStore = Depends(get_auth_store),
) -> UserResponse:
    settings = get_settings()
    if len(payload.new_password) < settings.min_password_length:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Password must be at least {settings.min_password_length} characters long.",
        )

    if payload.confirm_password is not None and payload.confirm_password != payload.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password and confirm password do not match.",
        )

    if store.user_has_password(user.id):
        if not payload.current_password:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Please enter your current password to change it.",
            )
        if not store.verify_user_password(user.id, payload.current_password):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Current password is incorrect.",
            )
        if payload.new_password == payload.current_password:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="New password must be different from your current password.",
            )

    if settings.check_leaked_passwords:
        is_bad, reason = is_password_leaked_or_weak(payload.new_password)
        if is_bad:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=reason,
            )

    updated = store.set_user_password(
        user.id,
        payload.new_password,
        keep_session_token=token,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="User not found.")
    background_tasks.add_task(
        send_password_changed_email,
        to_email=updated.email,
        name=updated.name,
        via_reset=False,
    )
    return UserResponse(user=_to_user_dto(updated))


@router.delete(
    "/account",
    response_model=StatusMessageResponse,
    summary="Permanently delete the authenticated user's account and data",
)
async def delete_account(
    payload: DeleteAccountRequest,
    background_tasks: BackgroundTasks,
    user: UserRecord = Depends(get_current_user),
    store: AuthStore = Depends(get_auth_store),
) -> StatusMessageResponse:
    if not store.user_has_password(user.id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please set an account password in Account & Profile → Password before deleting your account.",
        )

    if not payload.password or not payload.password.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter your account password to confirm deletion.",
        )
    if not store.verify_user_password(user.id, payload.password):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Incorrect password. Your account was not deleted.",
        )

    deleted_email = user.email
    deleted_name = user.name
    deleted = store.delete_user_account(user.id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found.")
    background_tasks.add_task(
        send_account_deleted_email,
        to_email=deleted_email,
        name=deleted_name,
    )
    return StatusMessageResponse(message="Your account and associated data have been permanently deleted.")


_WAITLIST_IP_BUCKET: dict[str, list[float]] = defaultdict(list)
_WAITLIST_MAX_PER_10MIN = 5


def _check_waitlist_spam(request: Request, honeypot: Optional[str]) -> None:
    if honeypot and honeypot.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid waitlist submission.",
        )
    ip = request.client.host if request.client else "unknown"
    now = time.time()
    cutoff = now - 600.0
    history = [ts for ts in _WAITLIST_IP_BUCKET[ip] if ts > cutoff]
    if len(history) >= _WAITLIST_MAX_PER_10MIN:
        _WAITLIST_IP_BUCKET[ip] = history
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many waitlist requests from this network. Please try again in a few minutes.",
        )
    history.append(now)
    _WAITLIST_IP_BUCKET[ip] = history


@router.post(
    "/waitlist",
    response_model=WaitlistResponse,
    summary="Join SAMVAD Pro early access waitlist and dispatch confirmation email",
)
async def join_waitlist(
    request: Request,
    payload: WaitlistRequest,
    store: AuthStore = Depends(get_auth_store),
) -> WaitlistResponse:
    _check_waitlist_spam(request, payload.website)
    result = store.add_to_waitlist(
        email=payload.email,
        name=payload.name,
    )
    email_sent = False
    if not result["already_joined"]:
        email_sent = send_waitlist_confirmation_email(
            to_email=payload.email,
            name=payload.name,
            position=result["position"],
        )

    msg = (
        f"You are already on the priority waitlist at position #{result['position']}."
        if result["already_joined"]
        else f"You have been added to the SAMVAD Pro waitlist at position #{result['position']}! We will email you at {payload.email} when early access opens."
    )

    return WaitlistResponse(
        status="already_joined" if result["already_joined"] else "joined",
        email=payload.email,
        position=result["position"],
        email_sent=email_sent,
        message=msg,
    )


@router.get(
    "/waitlist/unsubscribe",
    response_class=HTMLResponse,
    summary="One-click signed unsubscribe from SAMVAD Pro waitlist emails",
)
async def unsubscribe_waitlist_get(
    email: str,
    token: str,
    store: AuthStore = Depends(get_auth_store),
) -> HTMLResponse:
    if not verify_unsubscribe_token(email, token):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired unsubscribe link.",
        )
    store.remove_from_waitlist(email)
    safe_email = email.strip().lower().replace("<", "").replace(">", "")
    return HTMLResponse(
        content=f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Unsubscribed | SAMVAD</title></head>
<body style="font-family:-apple-system,Segoe UI,sans-serif;background:#0c1412;color:#f2f9f7;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;">
  <div style="max-width:440px;width:100%;background:#101c19;border:1px solid #214139;border-radius:16px;padding:28px;text-align:center;">
    <h1 style="margin:0 0 8px;font-size:20px;color:#a78bfa;">You&apos;re unsubscribed</h1>
    <p style="font-size:13px;color:#a0bfb7;line-height:1.6;"><strong>{safe_email}</strong> has been removed from the SAMVAD Pro waitlist and will no longer receive launch announcement emails.</p>
  </div>
</body>
</html>"""
    )


@router.post(
    "/waitlist/unsubscribe",
    response_model=StatusMessageResponse,
    summary="RFC 8058 one-click POST unsubscribe from SAMVAD Pro waitlist emails",
)
async def unsubscribe_waitlist_post(
    email: str,
    token: str,
    store: AuthStore = Depends(get_auth_store),
) -> StatusMessageResponse:
    if not verify_unsubscribe_token(email, token):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired unsubscribe link.",
        )
    store.remove_from_waitlist(email)
    return StatusMessageResponse(message="You have been unsubscribed from the SAMVAD Pro waitlist.")


@router.get(
    "/waitlist/status",
    response_model=WaitlistStatusResponse,
    summary="Check if an email is already on the SAMVAD Pro waitlist",
)
async def get_waitlist_status(
    email: str,
    store: AuthStore = Depends(get_auth_store),
) -> WaitlistStatusResponse:
    on_list = store.is_on_waitlist(email)
    pos = None
    if on_list:
        entry = store.add_to_waitlist(email=email)
        pos = entry["position"]

    return WaitlistStatusResponse(
        on_waitlist=on_list,
        email=email.strip().lower(),
        position=pos,
    )


def _verify_waitlist_admin(x_admin_key: Optional[str]) -> None:
    """Require configured admin/API key in non-dev or when configured."""
    settings = get_settings()
    expected = (settings.admin_api_key or settings.api_key or "").strip()
    if not expected:
        if settings.environment.value != "development":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="ADMIN_API_KEY must be configured to access waitlist exports outside development.",
            )
        return
    if not x_admin_key or not hmac.compare_digest(x_admin_key.strip(), expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-Admin-Key header.",
        )


@router.get(
    "/waitlist/entries",
    summary="List all SAMVAD Pro waitlist entries (admin only, no email spam)",
)
async def list_waitlist_entries(
    x_admin_key: Optional[str] = Header(default=None),
    store: AuthStore = Depends(get_auth_store),
) -> dict[str, object]:
    _verify_waitlist_admin(x_admin_key)
    entries = store.list_waitlist()
    return {"total": len(entries), "entries": entries}


@router.get(
    "/waitlist/export.csv",
    summary="Export all SAMVAD Pro waitlist entries as CSV (admin only)",
)
async def export_waitlist_csv(
    x_admin_key: Optional[str] = Header(default=None),
    store: AuthStore = Depends(get_auth_store),
) -> Response:
    _verify_waitlist_admin(x_admin_key)
    entries = store.list_waitlist()
    buf = io.StringIO()
    writer = csv.DictWriter(
        buf,
        fieldnames=["position", "id", "email", "name", "user_id", "created_at", "notified"],
    )
    writer.writeheader()
    writer.writerows(entries)
    return Response(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=samvad_pro_waitlist.csv"},
    )

