import type {
  AuthResponse,
  GoogleAuthPayload,
  LoginPayload,
  ProfileUpdatePayload,
  SignupPayload,
  User,
  UserResponse,
  WaitlistResponse,
  WaitlistStatusResponse,
} from "@/types/auth";
import { ApiClientError } from "@/lib/api/client";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

async function authFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...options.headers,
      },
    });
  } catch {
    throw new ApiClientError(
      "Cannot reach the SAMVAD backend server. It may be restarting or offline — please wait a few seconds and try again.",
      0
    );
  }

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiClientError(
      body?.detail || body?.error?.message || `Request failed (${res.status})`,
      res.status
    );
  }

  return res.json() as Promise<T>;
}

export async function signupUser(payload: SignupPayload): Promise<AuthResponse> {
  return authFetch<AuthResponse>("/api/v1/auth/signup", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function loginUser(payload: LoginPayload): Promise<AuthResponse> {
  return authFetch<AuthResponse>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function loginWithGoogle(payload: GoogleAuthPayload): Promise<AuthResponse> {
  return authFetch<AuthResponse>("/api/v1/auth/google", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getCurrentUser(token: string): Promise<User> {
  const res = await authFetch<UserResponse>("/api/v1/auth/me", {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  return res.user;
}

export async function updateUserProfile(
  token: string,
  payload: ProfileUpdatePayload
): Promise<User> {
  const res = await authFetch<UserResponse>("/api/v1/auth/profile", {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return res.user;
}

export async function logoutUser(token: string): Promise<void> {
  try {
    await authFetch<{ message: string }>("/api/v1/auth/logout", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch {
    // Ignore cleanup failure
  }
}

export async function verifyCurrentPassword(
  token: string,
  current_password: string
): Promise<{ status: string; message: string }> {
  return authFetch<{ status: string; message: string }>("/api/v1/auth/verify-password", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ current_password }),
  });
}

export async function setUserPassword(
  token: string,
  payload: { current_password?: string; new_password: string; confirm_password?: string }
): Promise<User> {
  const res = await authFetch<UserResponse>("/api/v1/auth/password", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return res.user;
}

export async function verifyEmailToken(
  token: string
): Promise<AuthResponse> {
  return authFetch<AuthResponse>("/api/v1/auth/verify-email", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function requestPasswordReset(
  email: string
): Promise<{ status: string; message: string }> {
  return authFetch<{ status: string; message: string }>("/api/v1/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function confirmPasswordReset(
  token: string,
  new_password: string
): Promise<{ status: string; message: string }> {
  return authFetch<{ status: string; message: string }>("/api/v1/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token, new_password }),
  });
}

export async function deleteUserAccount(
  token: string,
  payload: { password?: string; confirm_text?: string }
): Promise<{ status: string; message: string }> {
  return authFetch<{ status: string; message: string }>("/api/v1/auth/account", {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
}

/**
 * Derive crisp avatar initials from a display name:
 * - Single word ("Priya") -> "P"
 * - Multiple words ("Priya Sharma") -> "PS"
 */
export function getUserInitials(name: string): string {
  const parts = (name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0][0].toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export async function joinProWaitlist(
  email: string,
  name?: string
): Promise<WaitlistResponse> {
  return authFetch<WaitlistResponse>("/api/v1/auth/waitlist", {
    method: "POST",
    body: JSON.stringify({ email, name }),
  });
}

export async function getWaitlistStatus(
  email: string
): Promise<WaitlistStatusResponse> {
  return authFetch<WaitlistStatusResponse>(
    `/api/v1/auth/waitlist/status?email=${encodeURIComponent(email)}`
  );
}

