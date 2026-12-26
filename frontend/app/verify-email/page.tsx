"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { verifyEmailToken } from "@/lib/api/auth";
import type { AuthResponse } from "@/types/auth";
import { useAuth } from "@/context/AuthContext";
import { SamvadLogo, SamvadWordmark } from "@/components/ui/Icons";

// Deduplicate verification requests per token so React 19 Strict Mode
// double-effects don't consume the token on call #1 and show an error on call #2.
const pendingVerifications = new Map<string, Promise<AuthResponse>>();

function verifyOnce(token: string) {
  let promise = pendingVerifications.get(token);
  if (!promise) {
    promise = verifyEmailToken(token);
    pendingVerifications.set(token, promise);
  }
  return promise;
}

function VerifyEmailContent() {
  const { applySession } = useAuth();
  const params = useSearchParams();
  const token = params.get("token") || "";
  const [status, setStatus] = useState<"loading" | "success" | "error">("loading");
  const [message, setMessage] = useState("Verifying your email address...");
  const displayStatus = token ? status : "error";
  const displayMessage = token
    ? message
    : "Missing verification token. Please click the full link from your email.";

  useEffect(() => {
    if (!token) {
      return;
    }

    let active = true;
    verifyOnce(token)
      .then((res) => {
        if (!active) return;
        if (res.token && res.user) {
          applySession(res.token, res.user);
        }
        setStatus("success");
        setMessage(res.message || "Your email has been verified. You are now signed in!");
      })
      .catch((err: unknown) => {
        if (!active) return;
        setStatus("error");
        setMessage(
          err instanceof Error
            ? err.message
            : "This verification link is invalid or has expired."
        );
      });

    return () => {
      active = false;
    };
  }, [applySession, token]);

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-7 sm:p-8 text-center space-y-5 shadow-xl">
        <div className="flex flex-col items-center gap-2.5">
          <SamvadLogo className="w-10 h-10" />
          <SamvadWordmark className="h-[15px] w-auto" />
        </div>

        {displayStatus === "loading" && (
          <div className="space-y-3 py-2">
            <div className="w-6 h-6 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm text-[var(--text-secondary)]">{displayMessage}</p>
          </div>
        )}

        {displayStatus === "success" && (
          <div className="space-y-3">
            <h1 className="font-display font-bold text-xl text-[var(--status-success)]">
              Email Verified
            </h1>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{displayMessage}</p>
            <div className="pt-2">
              <Link
                href="/"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
              >
                Open Workspace &amp; Sign In
              </Link>
            </div>
          </div>
        )}

        {displayStatus === "error" && (
          <div className="space-y-3">
            <h1 className="font-display font-bold text-xl text-[var(--status-error)]">
              Verification Failed
            </h1>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{displayMessage}</p>
            <div className="pt-2">
              <Link
                href="/"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl text-xs font-semibold bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:border-[var(--accent)] transition-colors"
              >
                Back to Workspace
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
          Loading verification...
        </div>
      }
    >
      <VerifyEmailContent />
    </Suspense>
  );
}
