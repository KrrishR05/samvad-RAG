"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";

const CONSENT_KEY = "samvad_cookie_consent_v1";

export type CookieConsentValue = "essential" | "all";

export function CookieConsentBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(CONSENT_KEY);
      if (saved !== "essential" && saved !== "all") {
        // Delay slightly so initial workspace paint stays distraction-free
        const id = window.setTimeout(() => setVisible(true), 600);
        return () => window.clearTimeout(id);
      }
    } catch {
      // Ignore storage access failures
    }
  }, []);

  const choose = (choice: CookieConsentValue) => {
    try {
      window.localStorage.setItem(CONSENT_KEY, choice);
      window.dispatchEvent(
        new CustomEvent("samvad-consent-updated", { detail: choice })
      );
    } catch {
      // Ignore storage errors
    }
    setVisible(false);
  };

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-label="Cookie and storage preferences"
      className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-5 sm:max-w-md z-50 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)]/95 backdrop-blur-md shadow-2xl p-4 text-[var(--text-primary)] animate-in fade-in slide-in-from-bottom-2 duration-200"
    >
      <div className="space-y-3">
        <div className="space-y-1">
          <p className="text-xs font-mono-tech uppercase tracking-wider text-[var(--accent)] font-semibold">
            Cookies &amp; Privacy
          </p>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            SAMVAD uses essential browser storage for sign-in, theme, and isolated
            workspace sessions, plus cookieless Vercel Web Analytics for aggregate traffic.{" "}
            <Link
              href="/privacy"
              className="text-[var(--text-primary)] underline underline-offset-2 hover:text-[var(--accent)]"
            >
              Privacy Policy
            </Link>
          </p>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => choose("essential")}
            className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] transition-colors cursor-pointer"
          >
            Essential Only
          </button>
          <button
            type="button"
            onClick={() => choose("all")}
            className="px-3.5 py-1.5 rounded-lg text-[11.5px] font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer shadow-xs"
          >
            Accept All
          </button>
        </div>
      </div>
    </div>
  );
}
