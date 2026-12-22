"use client";

import React, { useEffect, useState } from "react";
import { SamvadLogo } from "@/components/ui/Icons";

export default function GoogleOAuthCallbackPage() {
  const [status, setStatus] = useState<"processing" | "error">("processing");
  const [message, setMessage] = useState("Completing Google sign-in...");

  useEffect(() => {
    const showError = (message: string) => {
      queueMicrotask(() => {
        setStatus("error");
        setMessage(message);
      });
    };

    try {
      const hash = window.location.hash.startsWith("#")
        ? window.location.hash.slice(1)
        : window.location.hash;
      const params = new URLSearchParams(hash);
      const idToken = params.get("id_token");
      const error = params.get("error");

      if (error) {
        showError(`Google sign-in cancelled or failed (${error}).`);
        return;
      }

      if (!idToken) {
        showError("No Google ID token returned. Please try again.");
        return;
      }

      if (window.opener) {
        window.opener.postMessage(
          {
            type: "GOOGLE_AUTH_SUCCESS",
            payload: { credential: idToken },
          },
          window.location.origin
        );
        window.close();
      } else {
        showError("Popup opener window not found. You can close this tab and try again.");
      }
    } catch {
      showError("Unable to process Google sign-in response.");
    }
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center bg-white text-[#1f1f1f] p-6">
      <div className="max-w-sm w-full text-center space-y-4">
        <div className="mx-auto w-12 h-12 rounded-xl bg-purple-50 border border-purple-100 flex items-center justify-center">
          <SamvadLogo className="w-7 h-7" />
        </div>
        {status === "processing" ? (
          <div className="flex items-center justify-center gap-2 text-sm text-[#444746]">
            <span className="w-4 h-4 border-2 border-purple-600 border-t-transparent rounded-full animate-spin" />
            <span>{message}</span>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-red-600">{message}</p>
            <button
              type="button"
              onClick={() => window.close()}
              className="px-4 py-2 rounded-full text-xs font-medium bg-[#1f1f1f] text-white cursor-pointer"
            >
              Close Window
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
