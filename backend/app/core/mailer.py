"""
SAMVAD Mailer & Transactional Notification Service

Dispatches emails using standard library smtplib + email.mime.
Gracefully logs and queues delivery when SMTP settings are not configured in backend/.env.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import smtplib
from email.header import Header
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr, formatdate, make_msgid
from typing import Optional
from urllib.parse import quote

import httpx

from app.core.config import get_settings
from app.core.logging import get_logger

logger = get_logger("core.mailer")


def _get_unsubscribe_secret() -> str:
    settings = get_settings()
    return (
        settings.unsubscribe_secret.strip()
        or settings.api_key
        or settings.smtp_password
        or "samvad-dev-unsubscribe-secret-set-UNSUBSCRIBE_SECRET-in-prod"
    )


def build_unsubscribe_token(email: str) -> str:
    """Create a deterministic HMAC-SHA256 unsubscribe token for an email address."""
    normalized = email.strip().lower().encode("utf-8")
    secret = _get_unsubscribe_secret().encode("utf-8")
    return hmac.new(secret, normalized, hashlib.sha256).hexdigest()[:32]


def verify_unsubscribe_token(email: str, token: str) -> bool:
    """Verify an HMAC-SHA256 unsubscribe token in constant time."""
    if not email or not token:
        return False
    expected = build_unsubscribe_token(email)
    return hmac.compare_digest(expected, token.strip())


def build_unsubscribe_url(email: str) -> str:
    """Build a signed one-click waitlist unsubscribe URL."""
    settings = get_settings()
    base = (settings.public_site_url or "http://localhost:3000").rstrip("/")
    token = build_unsubscribe_token(email)
    return f"{base}/api/v1/auth/waitlist/unsubscribe?email={quote(email.strip().lower())}&token={token}"


def send_waitlist_confirmation_email(
    to_email: str,
    name: Optional[str] = None,
    position: int = 1,
) -> bool:
    """
    Dispatch a branded confirmation email to a user who joined the SAMVAD Pro waitlist.

    Returns True if the email was successfully sent over SMTP, or False if SMTP
    is not configured or delivery encountered a transient network issue.
    """
    settings = get_settings()
    recipient_name = name.strip() if name and name.strip() else "Researcher"
    site_url = (settings.public_site_url or "http://localhost:3000").rstrip("/")
    mailing_address = settings.company_mailing_address.strip()
    unsubscribe_url = build_unsubscribe_url(to_email)

    subject = f"You're on the SAMVAD Pro Early Access Waitlist ✦ (#{position})"

    # Plain text version
    text_content = f"""Hello {recipient_name},

Thank you for showing interest in SAMVAD Pro!

We have reserved your spot on our early-access waitlist at position #{position}.

Here is what will unlock when SAMVAD Pro launches:
• Expanded knowledge base document indexing (PDF, DOCX, TXT, Markdown, HTML, JSON)
• Priority Indic voice synthesis (Sarvam Bulbul v3 across English, Hindi, Bengali, Tamil, Telugu, and Marathi)
• Deep multi-pass intensity reranking & reasoning
• Custom domain embeddings & SVD models
• Multi-turn research workspaces & full evidence export

Thank you again for supporting SAMVAD — we will email you at {to_email} as soon as SAMVAD Pro goes live.

Until then, you can continue using SAMVAD Free (or connect your own LLM API key in Settings -> Backend & Models anytime):
{site_url}

Warm regards,
The SAMVAD Research Team
{site_url}

---
You received this email because {to_email} joined the SAMVAD Pro waitlist.
Unsubscribe anytime: {unsubscribe_url}
Mailing Address: {mailing_address}
"""

    # HTML version with high-class typography & branding
    html_content = f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>{subject}</title>
  <style>
    body {{
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      background-color: #0c100e;
      color: #e4e9e6;
      margin: 0;
      padding: 32px 16px;
    }}
    .container {{
      max-width: 540px;
      margin: 0 auto;
      background-color: #121815;
      border: 1px solid #1f2a24;
      border-radius: 16px;
      overflow: hidden;
      box-shadow: 0 10px 30px rgba(0,0,0,0.5);
    }}
    .header {{
      background: linear-gradient(135deg, #1b2621 0%, #171d2b 100%);
      padding: 28px 24px;
      border-bottom: 1px solid #23312a;
      text-align: center;
    }}
    .badge {{
      display: inline-block;
      padding: 4px 10px;
      background-color: rgba(139, 92, 246, 0.15);
      border: 1px solid rgba(139, 92, 246, 0.4);
      color: #c4b5fd;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.5px;
      text-transform: uppercase;
      margin-bottom: 10px;
    }}
    .title {{
      font-size: 22px;
      font-weight: 700;
      color: #ffffff;
      margin: 0;
    }}
    .content {{
      padding: 28px 24px;
      font-size: 14px;
      line-height: 1.6;
      color: #cbd5d1;
    }}
    .position-box {{
      background-color: #161e1a;
      border: 1px solid #28372f;
      border-radius: 12px;
      padding: 16px;
      margin: 20px 0;
      text-align: center;
    }}
    .position-num {{
      font-size: 28px;
      font-weight: 800;
      color: #a78bfa;
      font-family: monospace;
    }}
    .feature-list {{
      list-style: none;
      padding: 0;
      margin: 16px 0;
    }}
    .feature-list li {{
      padding: 8px 0;
      border-bottom: 1px solid #1d2621;
      font-size: 13px;
    }}
    .feature-list li:last-child {{
      border-bottom: none;
    }}
    .cta-button {{
      display: block;
      width: fit-content;
      margin: 24px auto 0;
      padding: 12px 24px;
      background-color: #8b5cf6;
      color: #ffffff !important;
      text-decoration: none;
      border-radius: 10px;
      font-weight: 600;
      font-size: 13px;
    }}
    .footer {{
      padding: 20px 24px;
      background-color: #0e1310;
      border-top: 1px solid #1a231e;
      text-align: center;
      font-size: 11px;
      color: #7d8f86;
      line-height: 1.6;
    }}
    .footer a {{
      color: #a78bfa;
      text-decoration: underline;
    }}
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="badge">Early Access Waitlist</div>
      <h1 class="title">SAMVAD Pro ✦</h1>
    </div>
    <div class="content">
      <p>Hello <strong>{recipient_name}</strong>,</p>
      <p>Thank you for your interest in SAMVAD Pro. Your request for early access has been recorded!</p>
      
      <div class="position-box">
        <div style="font-size: 12px; color: #9bb0a5; margin-bottom: 4px;">YOUR PRIORITY WAITLIST POSITION</div>
        <div class="position-num">#{position}</div>
      </div>

      <p style="font-weight: 600; color: #ffffff;">Upcoming Pro Features in Active Development:</p>
      <ul class="feature-list">
        <li>✦ <strong>Expanded Knowledge Base:</strong> High-scale PDF, DOCX, TXT, Markdown, HTML &amp; JSON parsing.</li>
        <li>✦ <strong>Priority Indic Voice:</strong> Sarvam Bulbul v3 TTS across English, Hindi, Bengali, Tamil, Telugu &amp; Marathi.</li>
        <li>✦ <strong>Deep Multi-Pass Reranking:</strong> Extended reasoning for complex document queries.</li>
        <li>✦ <strong>Custom Embedding Models:</strong> Domain-specific fine-tuned vector representations.</li>
        <li>✦ <strong>Multi-Turn Workspaces:</strong> Save and export full evidence audit trails.</li>
      </ul>

      <p>We will email <strong>{to_email}</strong> the moment your early-access seat opens.</p>

      <a href="{site_url}" class="cta-button">Open Research Workspace</a>
    </div>
    <div class="footer">
      SAMVAD | संवाद — Intelligence Through Evidence<br>
      Voice-First Multilingual Retrieval-Augmented Generation Platform<br>
      <span style="color:#64756d;">{mailing_address}</span><br>
      You received this because you joined the SAMVAD Pro waitlist. &middot;
      <a href="{unsubscribe_url}">Unsubscribe</a>
    </div>
  </div>
</body>
</html>"""

    return _dispatch_email(
        to_email=to_email,
        subject=subject,
        text_content=text_content,
        html_content=html_content,
        label="waitlist confirmation",
        extra_headers={
            # RFC 8058 One-Click Unsubscribe headers (Gmail / Apple Mail / Yahoo requirement)
            "List-Unsubscribe": f"<{unsubscribe_url}>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
    )


def _get_clean_sender() -> tuple[str, str]:
    settings = get_settings()
    from_email = (settings.smtp_from_email or settings.smtp_user or "").strip()
    raw_name = re.sub(r"\s*<[^>]*>\s*", "", (settings.smtp_from_name or "SAMVAD | संवाद")).strip()
    clean_name = raw_name or "SAMVAD | संवाद"
    return clean_name, from_email


def _send_via_resend(
    *,
    to_email: str,
    subject: str,
    text_content: str,
    html_content: str,
    label: str,
    extra_headers: Optional[dict[str, str]] = None,
) -> bool:
    """Send transactional email via Resend HTTPS API (port 443 — works on Render Free tier)."""
    settings = get_settings()
    api_key = (settings.resend_api_key or "").strip()
    clean_name, from_email = _get_clean_sender()
    if not from_email:
        logger.warning("Failed to send %s email: SMTP_FROM_EMAIL is empty.", label)
        return False

    reply_to = (settings.smtp_user or from_email).strip()
    payload: dict[str, object] = {
        "from": f"{clean_name} <{from_email}>",
        "to": [to_email],
        "reply_to": reply_to,
        "subject": subject,
        "text": text_content,
        "html": html_content,
    }
    if extra_headers:
        payload["headers"] = extra_headers

    try:
        resp = httpx.post(
            "https://api.resend.com/emails",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=12.0,
        )
        if 200 <= resp.status_code < 300:
            logger.info("Successfully dispatched %s email to %s via Resend", label, to_email)
            return True
        logger.warning(
            "Resend rejected %s email to %s (HTTP %d): %s",
            label,
            to_email,
            resp.status_code,
            resp.text[:300],
        )
        return False
    except Exception as exc:
        logger.warning("Failed to send %s email to %s via Resend: %s", label, to_email, exc)
        return False


def _dispatch_email(
    *,
    to_email: str,
    subject: str,
    text_content: str,
    html_content: str,
    label: str,
    extra_headers: Optional[dict[str, str]] = None,
) -> bool:
    """Send via Resend HTTPS API when RESEND_API_KEY is configured, otherwise fall back to SMTP."""
    settings = get_settings()
    if (settings.resend_api_key or "").strip():
        return _send_via_resend(
            to_email=to_email,
            subject=subject,
            text_content=text_content,
            html_content=html_content,
            label=label,
            extra_headers=extra_headers,
        )

    msg = _build_mime_message(subject, to_email)
    if extra_headers:
        for hdr_key, hdr_val in extra_headers.items():
            msg[hdr_key] = hdr_val
    msg.attach(MIMEText(text_content, "plain", "utf-8"))
    msg.attach(MIMEText(html_content, "html", "utf-8"))
    return _send_smtp_message(msg, to_email, label)


def _build_mime_message(subject: str, to_email: str) -> MIMEMultipart:
    """
    Create a standards-compliant RFC 5322 MIME message with clean From/Reply-To,
    Date, and Message-ID headers to avoid duplicate-address and spam penalties.
    """
    settings = get_settings()
    from_email = (settings.smtp_from_email or settings.smtp_user or "").strip()
    raw_name = re.sub(r"\s*<[^>]*>\s*", "", (settings.smtp_from_name or "SAMVAD | संवाद")).strip()
    clean_name = raw_name or "SAMVAD | संवाद"
    encoded_name = Header(clean_name, "utf-8").encode()
    from_domain = from_email.split("@", 1)[1] if "@" in from_email else "samvad.local"

    msg = MIMEMultipart("alternative")
    msg["Subject"] = str(Header(subject, "utf-8"))
    msg["From"] = formataddr((encoded_name, from_email))
    msg["To"] = to_email
    msg["Reply-To"] = from_email
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain=from_domain)
    return msg


def _send_smtp_message(msg: MIMEMultipart, to_email: str, label: str) -> bool:
    """Send a prepared MIME message using configured SMTP settings (strips Gmail app-password spaces)."""
    settings = get_settings()
    if not settings.smtp_host or not settings.smtp_user:
        logger.info("%s email pending for %s (SMTP not configured).", label, to_email)
        return False

    try:
        if settings.smtp_port == 465:
            server = smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=15)
        else:
            server = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15)
            if settings.smtp_use_tls:
                server.starttls()

        if settings.smtp_password:
            server.login(settings.smtp_user, settings.smtp_password.replace(" ", ""))

        server.send_message(msg)
        server.quit()
        logger.info("Successfully dispatched %s email to %s", label, to_email)
        return True
    except Exception as exc:
        logger.warning("Failed to send %s email to %s: %s", label, to_email, exc)
        return False


def send_verification_email(
    to_email: str,
    verification_token: str,
    name: Optional[str] = None,
) -> bool:
    """Send an account email-verification link when REQUIRE_EMAIL_VERIFICATION is enabled."""
    settings = get_settings()
    recipient_name = name.strip() if name and name.strip() else "Researcher"
    origin = (settings.public_site_url or "http://localhost:3000").rstrip("/")
    verify_url = f"{origin}/verify-email?token={quote(verification_token)}"
    subject = "Verify your email for SAMVAD | संवाद"

    text_content = f"""Hello {recipient_name},

Welcome to SAMVAD! Please confirm your email address to activate your account:
{verify_url}

If you did not create this account, you can safely ignore this email.

Warm regards,
The SAMVAD Team
"""
    html_content = f"""<!DOCTYPE html>
<html><body style="font-family:-apple-system,Segoe UI,sans-serif;background:#0c1412;color:#f2f9f7;padding:32px 16px;margin:0;">
  <div style="max-width:520px;margin:0 auto;background:#101c19;border:1px solid #214139;border-radius:16px;padding:28px;">
    <h1 style="margin:0 0 12px;font-size:20px;color:#ffffff;">Verify your email</h1>
    <p style="font-size:14px;color:#a0bfb7;line-height:1.6;">Hello <strong style="color:#f2f9f7;">{recipient_name}</strong>, please confirm your email address to activate your SAMVAD account.</p>
    <p style="margin:24px 0;"><a href="{verify_url}" style="display:inline-block;padding:12px 22px;background:#a78bfa;color:#0c1412;text-decoration:none;border-radius:10px;font-weight:700;font-size:13px;">Verify Email Address</a></p>
    <p style="font-size:12px;color:#64857d;line-height:1.5;">Or copy this link into your browser:<br><span style="color:#a0bfb7;word-break:break-all;">{verify_url}</span></p>
    <p style="font-size:11px;color:#64857d;margin-top:24px;border-top:1px solid #19312b;padding-top:14px;">If you did not create a SAMVAD account, you can safely ignore this email.</p>
  </div>
</body></html>"""

    return _dispatch_email(
        to_email=to_email,
        subject=subject,
        text_content=text_content,
        html_content=html_content,
        label="verification",
    )


def send_password_reset_email(
    to_email: str,
    reset_token: str,
    name: Optional[str] = None,
    ttl_minutes: int = 30,
) -> bool:
    """Send a single-use, expiring password-reset link over SMTP."""
    settings = get_settings()
    recipient_name = name.strip() if name and name.strip() else "Researcher"
    origin = (settings.public_site_url or "http://localhost:3000").rstrip("/")
    reset_url = f"{origin}/reset-password?token={quote(reset_token)}"
    subject = "Reset your SAMVAD password"

    text_content = f"""Hello {recipient_name},

We received a request to reset your SAMVAD account password.
Use the link below within {ttl_minutes} minutes (single use):
{reset_url}

If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.

Warm regards,
The SAMVAD Team
"""
    html_content = f"""<!DOCTYPE html>
<html><body style="font-family:-apple-system,Segoe UI,sans-serif;background:#0c1412;color:#f2f9f7;padding:32px 16px;margin:0;">
  <div style="max-width:520px;margin:0 auto;background:#101c19;border:1px solid #214139;border-radius:16px;padding:28px;">
    <h1 style="margin:0 0 12px;font-size:20px;color:#ffffff;">Reset your password</h1>
    <p style="font-size:14px;color:#a0bfb7;line-height:1.6;">Hello <strong style="color:#f2f9f7;">{recipient_name}</strong>, click below to set a new password for your SAMVAD account. This link expires in <strong style="color:#f2f9f7;">{ttl_minutes} minutes</strong> and can only be used once.</p>
    <p style="margin:24px 0;"><a href="{reset_url}" style="display:inline-block;padding:12px 22px;background:#a78bfa;color:#0c1412;text-decoration:none;border-radius:10px;font-weight:700;font-size:13px;">Reset Password</a></p>
    <p style="font-size:12px;color:#64857d;line-height:1.5;">Or copy this link into your browser:<br><span style="color:#a0bfb7;word-break:break-all;">{reset_url}</span></p>
    <p style="font-size:11px;color:#64857d;margin-top:24px;border-top:1px solid #19312b;padding-top:14px;">If you did not request this reset, you can safely ignore this email.</p>
  </div>
</body></html>"""

    return _dispatch_email(
        to_email=to_email,
        subject=subject,
        text_content=text_content,
        html_content=html_content,
        label="password reset",
    )


def send_welcome_email(
    to_email: str,
    name: Optional[str] = None,
) -> bool:
    """Send a warm branded welcome email to newly registered SAMVAD users."""
    settings = get_settings()
    recipient_name = name.strip() if name and name.strip() else "Researcher"
    site_url = (settings.public_site_url or "http://localhost:3000").rstrip("/")
    subject = "Welcome to SAMVAD | संवाद"

    text_content = f"""Hello {recipient_name},

Welcome to SAMVAD — Intelligence Through Evidence!

Your research workspace is ready. Here's how to get started:
• Upload your documents (PDF, DOCX, TXT, Markdown, HTML, JSON) in Knowledge Base.
• Ask questions by text or voice across English, Hindi, Bengali, Tamil, Telugu, and Marathi.
• Click any citation badge [1], [2] to inspect the exact source passage and pipeline trace.
• Optional: Connect your own LLM API key anytime in Settings -> Backend & Models.

Open your workspace:
{site_url}

Need help or have feedback? Simply reply to this email or contact samvad.support@gmail.com.

Warm regards,
The SAMVAD Team
{settings.company_mailing_address}
"""
    html_content = f"""<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>{subject}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background-color:#0c1412;color:#f2f9f7;margin:0;padding:32px 16px;">
  <div style="max-width:540px;margin:0 auto;background-color:#101c19;border:1px solid #214139;border-radius:16px;overflow:hidden;">
    <div style="background:#152723;padding:28px 24px;border-bottom:1px solid #214139;text-align:center;">
      <div style="font-size:11px;font-family:monospace;letter-spacing:2px;color:#a78bfa;text-transform:uppercase;margin-bottom:8px;">Intelligence Through Evidence</div>
      <h1 style="margin:0;font-size:24px;font-weight:700;color:#ffffff;">Welcome to SAMVAD</h1>
    </div>
    <div style="padding:28px 24px;font-size:14px;line-height:1.65;color:#cbd5d1;">
      <p style="margin-top:0;">Hello <strong style="color:#f2f9f7;">{recipient_name}</strong>,</p>
      <p>Your account is ready. You now have your own isolated, evidence-grounded multilingual research workspace.</p>
      <ul style="padding-left:18px;margin:18px 0;color:#a0bfb7;font-size:13px;line-height:1.7;">
        <li><strong style="color:#f2f9f7;">Upload documents:</strong> PDF, DOCX, TXT, Markdown, HTML, and JSON in your Knowledge Base.</li>
        <li><strong style="color:#f2f9f7;">Ask by text or voice:</strong> English, Hindi, Bengali, Tamil, Telugu, and Marathi with auto-detection.</li>
        <li><strong style="color:#f2f9f7;">Verify every answer:</strong> Click inline citations to inspect the exact retrieved passages.</li>
        <li><strong style="color:#f2f9f7;">Optional BYOK:</strong> Connect your own LLM API key anytime in Settings.</li>
      </ul>
      <p style="text-align:center;margin:26px 0 12px;">
        <a href="{site_url}" style="display:inline-block;padding:12px 26px;background-color:#a78bfa;color:#0c1412;text-decoration:none;border-radius:10px;font-weight:700;font-size:13px;">Open Research Workspace</a>
      </p>
      <p style="font-size:12px;color:#64857d;text-align:center;margin-bottom:0;">Questions or feedback? Just reply to this email.</p>
    </div>
    <div style="padding:18px 24px;background-color:#0c1412;border-top:1px solid #19312b;text-align:center;font-size:11px;color:#64857d;line-height:1.6;">
      SAMVAD | संवाद &middot; {settings.company_mailing_address}<br>
      samvad.support@gmail.com
    </div>
  </div>
</body>
</html>"""

    return _dispatch_email(
        to_email=to_email,
        subject=subject,
        text_content=text_content,
        html_content=html_content,
        label="welcome",
    )


def send_password_changed_email(
    to_email: str,
    name: Optional[str] = None,
    *,
    via_reset: bool = False,
) -> bool:
    """Send a security notification email confirming that an account password was updated."""
    from datetime import datetime, timedelta, timezone

    settings = get_settings()
    recipient_name = name.strip() if name and name.strip() else "Researcher"
    site_url = (settings.public_site_url or "http://localhost:3000").rstrip("/")
    ist = timezone(timedelta(hours=5, minutes=30))
    changed_at = datetime.now(ist).strftime("%B %d, %Y at %I:%M %p IST")
    action_label = "reset" if via_reset else "changed"
    subject = "Security alert: Your SAMVAD password was changed"

    text_content = f"""Hello {recipient_name},

This is a confirmation that the password for your SAMVAD account ({to_email}) was {action_label} on {changed_at}.

For your security, other active sessions have been signed out.

If you made this change, no further action is needed.

If you did NOT make this change, please contact us immediately at samvad.support@gmail.com or reset your password right away from the sign-in screen:
{site_url}

— SAMVAD | संवाद
{settings.company_mailing_address}
"""
    html_content = f"""<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>{subject}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background-color:#0c1412;color:#f2f9f7;margin:0;padding:32px 16px;">
  <div style="max-width:540px;margin:0 auto;background-color:#101c19;border:1px solid #214139;border-radius:16px;overflow:hidden;">
    <div style="background:#152723;padding:26px 24px;border-bottom:1px solid #214139;text-align:center;">
      <div style="font-size:11px;font-family:monospace;letter-spacing:2px;color:#a78bfa;text-transform:uppercase;margin-bottom:8px;">Security Notice</div>
      <h1 style="margin:0;font-size:22px;font-weight:700;color:#ffffff;">Password {action_label.capitalize()}</h1>
    </div>
    <div style="padding:28px 24px;font-size:14px;line-height:1.65;color:#cbd5d1;">
      <p style="margin-top:0;">Hello <strong style="color:#f2f9f7;">{recipient_name}</strong>,</p>
      <p>The password for your SAMVAD account (<strong style="color:#f2f9f7;">{to_email}</strong>) was successfully <strong style="color:#34d399;">{action_label}</strong> on <strong style="color:#f2f9f7;">{changed_at}</strong>.</p>
      <div style="background-color:#152723;border:1px solid #234e42;border-radius:12px;padding:14px 16px;margin:20px 0;font-size:13px;color:#a0bfb7;">
        For your security, other active sessions have been signed out automatically. Your updated password is also now required for permanent account deletion.
      </div>
      <p style="font-size:13px;color:#a0bfb7;">If you made this change, you can safely ignore this email.</p>
      <p style="font-size:13px;color:#fca5a5;">Didn&apos;t make this change? Reset your password immediately or email <a href="mailto:samvad.support@gmail.com" style="color:#a78bfa;">samvad.support@gmail.com</a>.</p>
      <p style="text-align:center;margin:24px 0 8px;">
        <a href="{site_url}/settings?tab=account" style="display:inline-block;padding:11px 24px;background-color:#a78bfa;color:#0c1412;text-decoration:none;border-radius:10px;font-weight:700;font-size:13px;">Review Account Settings</a>
      </p>
    </div>
    <div style="padding:18px 24px;background-color:#0c1412;border-top:1px solid #19312b;text-align:center;font-size:11px;color:#64857d;line-height:1.6;">
      SAMVAD | संवाद &middot; {settings.company_mailing_address}<br>
      samvad.support@gmail.com
    </div>
  </div>
</body>
</html>"""

    return _dispatch_email(
        to_email=to_email,
        subject=subject,
        text_content=text_content,
        html_content=html_content,
        label="password-changed",
    )


def send_account_deleted_email(
    to_email: str,
    name: Optional[str] = None,
) -> bool:
    """Send a confirmation email after a user permanently deletes their SAMVAD account."""
    from datetime import datetime, timedelta, timezone

    settings = get_settings()
    recipient_name = name.strip() if name and name.strip() else "Researcher"
    site_url = (settings.public_site_url or "http://localhost:3000").rstrip("/")
    ist = timezone(timedelta(hours=5, minutes=30))
    deleted_at = datetime.now(ist).strftime("%B %d, %Y at %I:%M %p IST")
    subject = "Your SAMVAD account has been permanently deleted"

    text_content = f"""Hello {recipient_name},

This email confirms that your SAMVAD account ({to_email}) was permanently deleted on {deleted_at}.

What was removed:
• Your account profile and credentials
• All active sign-in sessions
• All uploaded documents and parsed text chunks
• Any shared workspace links you created

Thank you for trying SAMVAD. You're always welcome back if you ever decide to create a new account:
{site_url}

If you did NOT request this deletion or have any questions, please contact us at samvad.support@gmail.com.

Warm regards,
The SAMVAD Team
{settings.company_mailing_address}
"""
    html_content = f"""<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>{subject}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background-color:#0c1412;color:#f2f9f7;margin:0;padding:32px 16px;">
  <div style="max-width:540px;margin:0 auto;background-color:#101c19;border:1px solid #3f2222;border-radius:16px;overflow:hidden;">
    <div style="background:#1c1414;padding:26px 24px;border-bottom:1px solid #3f2222;text-align:center;">
      <div style="font-size:11px;font-family:monospace;letter-spacing:2px;color:#f87171;text-transform:uppercase;margin-bottom:8px;">Account Confirmation</div>
      <h1 style="margin:0;font-size:22px;font-weight:700;color:#ffffff;">Account Permanently Deleted</h1>
    </div>
    <div style="padding:28px 24px;font-size:14px;line-height:1.65;color:#cbd5d1;">
      <p style="margin-top:0;">Hello <strong style="color:#f2f9f7;">{recipient_name}</strong>,</p>
      <p>Your SAMVAD account (<strong style="color:#f2f9f7;">{to_email}</strong>) was permanently deleted on <strong style="color:#f2f9f7;">{deleted_at}</strong> after password confirmation.</p>
      <div style="background-color:#152723;border:1px solid #214139;border-radius:12px;padding:16px 18px;margin:20px 0;">
        <div style="font-size:11px;font-family:monospace;text-transform:uppercase;letter-spacing:1px;color:#a0bfb7;margin-bottom:8px;">Permanently Removed</div>
        <ul style="margin:0;padding-left:18px;font-size:13px;color:#cbd5d1;line-height:1.7;">
          <li>Your user profile and password credentials</li>
          <li>All active login sessions</li>
          <li>Uploaded documents and parsed chunks</li>
          <li>Shared research links created by this account</li>
        </ul>
      </div>
      <p style="font-size:13px;color:#a0bfb7;">Thank you for using SAMVAD. If you ever want to return, you can create a new account anytime.</p>
      <p style="font-size:12px;color:#fca5a5;margin-bottom:0;">Didn&apos;t request this deletion or have feedback? Contact <a href="mailto:samvad.support@gmail.com" style="color:#a78bfa;">samvad.support@gmail.com</a>.</p>
    </div>
    <div style="padding:18px 24px;background-color:#0c1412;border-top:1px solid #19312b;text-align:center;font-size:11px;color:#64857d;line-height:1.6;">
      SAMVAD | संवाद &middot; {settings.company_mailing_address}<br>
      samvad.support@gmail.com
    </div>
  </div>
</body>
</html>"""

    return _dispatch_email(
        to_email=to_email,
        subject=subject,
        text_content=text_content,
        html_content=html_content,
        label="account-deleted",
    )

