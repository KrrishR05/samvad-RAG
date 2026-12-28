/**
 * Client-side tracking for unauthenticated guest free-preview quota and
 * explicit logout lockouts.
 *
 * The FastAPI backend independently enforces the 2-query preview cap per IP
 * (persisted in `guest_trial_usage`) and rejects unauthenticated uploads,
 * deletes, and BYOK verification with HTTP 401 (`AUTH_REQUIRED`).
 */

export const GUEST_QUERY_LIMIT = 2;
export const GUEST_USAGE_KEY = "samvad_guest_queries_used_v1";
export const EXPLICIT_LOGOUT_KEY = "samvad_explicit_logout";

export const GUEST_MESSAGES = {
  trialExhausted:
    "You've used your 2 free preview queries. Sign up or log in to continue using SAMVAD.",
  loggedOut:
    "You've been signed out. Please log in again to continue using SAMVAD.",
  uploadRequired:
    "Sign up or log in to upload, index, and manage your own documents.",
  byokRequired:
    "Sign up or log in to verify and connect your own API key (BYOK).",
  voiceRequired:
    "Please log in to use voice queries and speech playback.",
} as const;

function notifyGuestUpdated(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("samvad-guest-updated"));
  }
}

export function isExplicitlyLoggedOut(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(EXPLICIT_LOGOUT_KEY) === "true";
  } catch {
    return false;
  }
}

export function getGuestQueriesUsed(): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.localStorage.getItem(GUEST_USAGE_KEY);
    const n = raw ? parseInt(raw, 10) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function setGuestQueriesUsed(count: number): void {
  if (typeof window === "undefined") return;
  try {
    const safe = Math.max(0, Math.min(GUEST_QUERY_LIMIT, Math.floor(count)));
    window.localStorage.setItem(GUEST_USAGE_KEY, String(safe));
    notifyGuestUpdated();
  } catch {
    // Ignore storage restrictions
  }
}

export function incrementGuestQueriesUsed(): number {
  const next = Math.min(GUEST_QUERY_LIMIT, getGuestQueriesUsed() + 1);
  setGuestQueriesUsed(next);
  return next;
}

export function syncGuestRemainingFromHeader(remainingHeader: string | null): void {
  if (!remainingHeader) return;
  const remaining = parseInt(remainingHeader, 10);
  if (Number.isFinite(remaining)) {
    const used = Math.max(0, GUEST_QUERY_LIMIT - Math.max(0, remaining));
    setGuestQueriesUsed(used);
  }
}
