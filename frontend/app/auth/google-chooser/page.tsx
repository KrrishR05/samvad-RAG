"use client";

import React, { useState } from "react";
import { SamvadLogo } from "@/components/ui/Icons";

export default function GoogleChooserPopup() {
  const [customEmail, setCustomEmail] = useState("");
  const [customName, setCustomName] = useState("");
  const [isAuthorizing, setIsAuthorizing] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedEmail = customEmail.trim().toLowerCase();
    if (!cleanedEmail) return;

    setIsAuthorizing(true);
    const derivedName = customName.trim() || cleanedEmail.split("@")[0];

    setTimeout(() => {
      const googleId = "goog_dev_" + btoa(cleanedEmail).replace(/[^a-zA-Z0-9]/g, "").slice(0, 16);
      const avatarUrl = `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(
        derivedName
      )}&backgroundColor=8b5cf6,ec4899,3b82f6`;

      if (window.opener) {
        window.opener.postMessage(
          {
            type: "GOOGLE_AUTH_SUCCESS",
            payload: {
              google_id: googleId,
              email: cleanedEmail,
              name: derivedName,
              avatar_url: avatarUrl,
            },
          },
          window.location.origin
        );
      }

      window.close();
    }, 350);
  };

  return (
    <div className="min-h-screen bg-white text-[#1f1f1f] flex flex-col justify-between p-6 sm:p-10 font-sans">
      {/* Top Google Header */}
      <div className="flex items-center justify-between gap-2 mb-6">
        <div className="flex items-center gap-2">
          <GoogleIcon className="w-5 h-5" />
          <span className="text-xs font-medium text-[#444746]">
            Sign in with Google
          </span>
        </div>
        <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
          Local Dev Mode
        </span>
      </div>

      {/* Main Content */}
      <div className="max-w-md w-full mx-auto my-auto py-2">
        <div className="flex items-start gap-4 mb-5">
          <div className="p-2 rounded-xl bg-purple-50 border border-purple-100 shadow-xs shrink-0">
            <SamvadLogo className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl font-normal text-[#1f1f1f] tracking-tight leading-tight">
              Continue with Google
            </h1>
            <p className="text-sm text-[#444746] mt-1">
              to continue to <strong className="font-semibold text-purple-700">SAMVAD</strong>
            </p>
          </div>
        </div>

        {/* Honest local dev notice */}
        <div className="mb-5 p-3.5 rounded-xl bg-[#f8fafd] border border-[#e0e2e0] text-xs text-[#444746] leading-relaxed">
          <strong className="text-[#1f1f1f]">Google OAuth Client ID is not configured yet.</strong>{" "}
          For browser privacy, websites can only show your live Chrome Google accounts after adding{" "}
          <code className="px-1 py-0.5 rounded bg-white border border-[#e0e2e0] text-[11px]">
            NEXT_PUBLIC_GOOGLE_CLIENT_ID
          </code>{" "}
          and{" "}
          <code className="px-1 py-0.5 rounded bg-white border border-[#e0e2e0] text-[11px]">
            GOOGLE_CLIENT_ID
          </code>
          . Enter any email below to sign in during local development.
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-[#444746] mb-1">
              Display Name (optional)
            </label>
            <input
              type="text"
              placeholder="Your Name"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-[#747775] focus:border-[#0b57d0] focus:outline-none text-[#1f1f1f]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#444746] mb-1">
              Google Email Address
            </label>
            <input
              type="email"
              required
              autoComplete="email"
              placeholder="you@gmail.com"
              value={customEmail}
              onChange={(e) => setCustomEmail(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-[#747775] focus:border-[#0b57d0] focus:outline-none text-[#1f1f1f]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => window.close()}
              className="px-4 py-2 rounded-full text-xs font-medium text-[#5f6368] hover:bg-[#f2f2f2] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isAuthorizing || !customEmail.trim()}
              className="px-5 py-2 rounded-full text-xs font-medium bg-[#0b57d0] hover:bg-[#0842a0] text-white transition-colors cursor-pointer disabled:opacity-50"
            >
              {isAuthorizing ? "Signing in..." : "Continue"}
            </button>
          </div>
        </form>
      </div>

      {/* Footer Bar */}
      <div className="flex items-center justify-between text-xs text-[#5f6368] pt-6 border-t border-[#f2f2f2]">
        <span>English (United States)</span>
        <span>Local Dev OAuth Simulator</span>
      </div>
    </div>
  );
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
      />
    </svg>
  );
}
