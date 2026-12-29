"use client";

import React, { startTransition, Suspense, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ApiClientError, getPipelineStatus, healthCheck, verifyByokCredentials } from "@/lib/api/client";
import { GUEST_MESSAGES } from "@/lib/guest";
import type {
  HealthResponse,
  PipelineStatusResponse,
  RetrieverStrategy,
} from "@/types/api";
import { AppShell } from "@/components/layout/AppShell";
import { useTheme } from "@/components/layout/ThemeProvider";
import { useAuth } from "@/context/AuthContext";
import { getUserInitials, getWaitlistStatus, joinProWaitlist, requestPasswordReset, verifyCurrentPassword } from "@/lib/api/auth";
import {
  BYOK_PROVIDERS,
  clearByokConfig,
  DEFAULT_BYOK_CONFIG,
  detectKeyMismatchInfo,
  hasActiveByokLlm,
  loadByokConfig,
  resolveActiveLlmDisplay,
  saveByokConfig,
  type ByokConfig,
  type ByokProvider,
} from "@/lib/byok";

const PREFS_KEY = "samvad_workbench_prefs_v1";

type SettingsTab = "general" | "account" | "plan" | "diagnostics";

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs">Loading settings...</div>}>
      <SettingsContent />
    </Suspense>
  );
}

function SettingsContent() {
  const { theme, setTheme } = useTheme();
  const { user, token, isReady: authReady, isAuthenticated, openAuthModal, logout, updateProfile, setPassword, deleteAccount } = useAuth();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    const tabParam = searchParams.get("tab") as SettingsTab | null;
    return tabParam && ["general", "account", "plan", "diagnostics"].includes(tabParam)
      ? tabParam
      : "general";
  });

  const handleTabChange = (tab: SettingsTab) => {
    setActiveTab(tab);
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", tab);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [status, setStatus] = useState<PipelineStatusResponse | null>(null);
  const [defaultStrategy, setDefaultStrategy] = useState<RetrieverStrategy>("hybrid");
  const [autoOpenInspector, setAutoOpenInspector] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Edit profile state
  const [editName, setEditName] = useState(user?.name || "");
  const [nameSaved, setNameSaved] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [idCopied, setIdCopied] = useState(false);
  // Password setting / change state (strict 2-step verification for existing passwords)
  const [currentPw, setCurrentPw] = useState("");
  const [currentPwVerified, setCurrentPwVerified] = useState(false);
  const [verifyingCurrentPw, setVerifyingCurrentPw] = useState(false);
  const [newPw, setNewPw] = useState("");
  const [confirmNewPw, setConfirmNewPw] = useState("");
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmNewPw, setShowConfirmNewPw] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);
  const [pwSaved, setPwSaved] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwResetSending, setPwResetSending] = useState(false);
  const [pwResetNotice, setPwResetNotice] = useState<string | null>(null);
  const [pwResetCooldown, setPwResetCooldown] = useState(0);
  // Danger zone (GitHub-style password-confirmed account deletion modal)
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [showDeletePw, setShowDeletePw] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [waitlistNotice, setWaitlistNotice] = useState(false);
  const [onWaitlist, setOnWaitlist] = useState(false);
  const [waitlistPos, setWaitlistPos] = useState<number | null>(null);
  const [waitlistMsg, setWaitlistMsg] = useState<string | null>(null);
  const [waitlistLoading, setWaitlistLoading] = useState(false);

  // BYOK (Bring Your Own Key) state
  const [byok, setByok] = useState<ByokConfig>({ ...DEFAULT_BYOK_CONFIG });
  const [savedByokSnapshot, setSavedByokSnapshot] = useState<ByokConfig>({ ...DEFAULT_BYOK_CONFIG });
  const [showLlmKey, setShowLlmKey] = useState(false);
  const [showSarvamKey, setShowSarvamKey] = useState(false);
  const [byokNotice, setByokNotice] = useState<"saved" | "reset" | null>(null);
  const [byokError, setByokError] = useState<string | null>(null);
  const [byokVerifiedMsg, setByokVerifiedMsg] = useState<string | null>(null);
  const [byokVerifying, setByokVerifying] = useState(false);

  useEffect(() => {
    const tabParam = searchParams.get("tab") as SettingsTab;
    if (tabParam && ["general", "account", "plan", "diagnostics"].includes(tabParam)) {
      startTransition(() => setActiveTab(tabParam));
    }
  }, [searchParams]);

  useEffect(() => {
    if (user?.name) {
      startTransition(() => setEditName(user.name));
    }
    if (user?.email) {
      getWaitlistStatus(user.email)
        .then((res) => {
          if (res.on_waitlist) {
            setOnWaitlist(true);
            setWaitlistPos(res.position ?? null);
          }
        })
        .catch(() => {
          // Waitlist status lookup is optional on initial settings render
        });
    }
  }, [user]);

  const refreshDiagnostics = () => {
    Promise.allSettled([healthCheck(), getPipelineStatus()]).then(
      ([h, p]) => {
        if (h.status === "fulfilled") setHealth(h.value);
        if (p.status === "fulfilled") setStatus(p.value);
      }
    );
  };

  useEffect(() => {
    refreshDiagnostics();
    window.addEventListener("samvad-byok-updated", refreshDiagnostics);

    const id = window.setTimeout(() => {
      const loaded = loadByokConfig();
      setByok(loaded);
      setSavedByokSnapshot(loaded);
      try {
        const raw = window.localStorage.getItem(PREFS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (
            parsed?.defaultStrategy === "hybrid" ||
            parsed?.defaultStrategy === "dense" ||
            parsed?.defaultStrategy === "lexical"
          ) {
            setDefaultStrategy(parsed.defaultStrategy);
          }
          if (typeof parsed?.autoOpenInspector === "boolean") {
            setAutoOpenInspector(parsed.autoOpenInspector);
          }
        }
      } catch {
        // Ignore storage errors
      }
    }, 0);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("samvad-byok-updated", refreshDiagnostics);
    };
  }, []);

  const savePrefs = (
    nextStrategy: RetrieverStrategy,
    nextAutoOpen: boolean
  ) => {
    setDefaultStrategy(nextStrategy);
    setAutoOpenInspector(nextAutoOpen);
    try {
      window.localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          defaultStrategy: nextStrategy,
          autoOpenInspector: nextAutoOpen,
        })
      );
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1500);
    } catch {
      // Ignore
    }
  };

  const handleSaveName = async () => {
    if (!editName.trim() || !user) return;
    setNameError(null);
    try {
      await updateProfile({ name: editName.trim() });
      setNameSaved(true);
      setTimeout(() => setNameSaved(false), 2000);
    } catch (err) {
      setNameError(err instanceof Error ? err.message : "Could not update display name.");
    }
  };

  const userHasPassword = user?.has_password ?? user?.provider === "email";
  const isGoogleLinked = Boolean(user?.google_id || user?.provider === "google");

  useEffect(() => {
    if (pwResetCooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setPwResetCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [pwResetCooldown]);

  // Live password strength & requirement indicators
  const pwHasMinLen = newPw.length >= 8;
  const pwHasMixedCase = /[a-z]/.test(newPw) && /[A-Z]/.test(newPw);
  const pwHasNumOrSym = /[\d\W_]/.test(newPw);
  const pwIsDifferent = !userHasPassword || !currentPw || newPw !== currentPw;
  const pwMatches = confirmNewPw.length > 0 && newPw === confirmNewPw;
  const pwStrengthScore = newPw
    ? Number(pwHasMinLen) +
      Number(newPw.length >= 12) +
      Number(pwHasMixedCase) +
      Number(pwHasNumOrSym)
    : 0;
  const pwStrengthMeta =
    pwStrengthScore <= 1
      ? { label: "Weak", color: "bg-[var(--status-error)]", text: "text-[var(--status-error)]" }
      : pwStrengthScore === 2
      ? { label: "Fair", color: "bg-[var(--status-warning)]", text: "text-[var(--status-warning)]" }
      : pwStrengthScore === 3
      ? { label: "Good", color: "bg-[var(--brand-mint)]", text: "text-[var(--brand-mint)]" }
      : { label: "Strong", color: "bg-[var(--status-success)]", text: "text-[var(--status-success)]" };

  const handleCopyUserId = async () => {
    if (!user?.id) return;
    try {
      await navigator.clipboard.writeText(user.id);
      setIdCopied(true);
      setTimeout(() => setIdCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleVerifyCurrentPassword = async () => {
    if (!token || !currentPw) {
      setPwError("Please enter your current password first.");
      return;
    }
    setPwError(null);
    setPwSaved(false);
    setVerifyingCurrentPw(true);
    try {
      await verifyCurrentPassword(token, currentPw);
      setCurrentPwVerified(true);
      setShowCurrentPw(false);
    } catch (err) {
      setCurrentPwVerified(false);
      setPwError(
        err instanceof Error ? err.message : "Current password is incorrect."
      );
    } finally {
      setVerifyingCurrentPw(false);
    }
  };

  const handleResetPasswordStep = () => {
    setCurrentPw("");
    setCurrentPwVerified(false);
    setNewPw("");
    setConfirmNewPw("");
    setShowCurrentPw(false);
    setShowNewPw(false);
    setShowConfirmNewPw(false);
    setPwError(null);
    setPwResetNotice(null);
  };

  const handleForgotPasswordInSettings = async () => {
    if (!user?.email || pwResetSending || pwResetCooldown > 0) return;
    setPwError(null);
    setPwResetNotice(null);
    setPwSaved(false);
    setPwResetSending(true);
    try {
      await requestPasswordReset(user.email);
      setPwResetNotice(
        `Password reset link sent to ${user.email}. Open it within 30 minutes to set a new password (check Spam or All Mail if you don't see it).`
      );
      setPwResetCooldown(60);
    } catch (err) {
      setPwError(
        err instanceof Error
          ? err.message
          : "Unable to send password reset link right now. Please try again."
      );
    } finally {
      setPwResetSending(false);
    }
  };

  const canEditNewPassword = !userHasPassword || currentPwVerified;

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setPwError(null);
    setPwSaved(false);

    if (userHasPassword && !currentPwVerified) {
      await handleVerifyCurrentPassword();
      return;
    }
    if (userHasPassword && !currentPw) {
      setPwError("Please enter and verify your current password first.");
      return;
    }
    if (newPw.length < 8) {
      setPwError("New password must be at least 8 characters long.");
      return;
    }
    if (userHasPassword && newPw === currentPw) {
      setPwError("New password must be different from your current password.");
      return;
    }
    if (newPw !== confirmNewPw) {
      setPwError("New passwords do not match.");
      return;
    }

    setPwLoading(true);
    try {
      await setPassword({
        current_password: userHasPassword ? currentPw : undefined,
        new_password: newPw,
        confirm_password: confirmNewPw,
      });
      setCurrentPw("");
      setCurrentPwVerified(false);
      setNewPw("");
      setConfirmNewPw("");
      setShowCurrentPw(false);
      setShowNewPw(false);
      setShowConfirmNewPw(false);
      setPwSaved(true);
      setTimeout(() => setPwSaved(false), 6000);
    } catch (err) {
      setPwError(err instanceof Error ? err.message : "Could not update password.");
    } finally {
      setPwLoading(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setDeleteError(null);

    if (!userHasPassword) {
      setDeleteError("Please set an account password in the Password section before deleting your account.");
      return;
    }
    if (!deletePassword.trim()) {
      setDeleteError("Please enter your account password to confirm deletion.");
      return;
    }

    setDeleteLoading(true);
    try {
      await deleteAccount({ password: deletePassword });
      setDeleteOpen(false);
      setDeletePassword("");
      window.location.href = "/";
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Incorrect password. Your account was not deleted.");
    } finally {
      setDeleteLoading(false);
    }
  };

  const selectedByokMeta =
    BYOK_PROVIDERS.find((p) => p.id === byok.provider) ?? BYOK_PROVIDERS[0];
  const isByokActive = hasActiveByokLlm(savedByokSnapshot);
  const isSarvamByokActive = savedByokSnapshot.sarvamApiKey.trim().length > 0;
  const activeLlmDisplay = resolveActiveLlmDisplay(status, savedByokSnapshot);
  const mismatchInfo = detectKeyMismatchInfo(byok.provider, byok.apiKey);
  const mismatchProviderId = mismatchInfo?.switchTo ?? null;
  const mismatchMeta = mismatchProviderId
    ? BYOK_PROVIDERS.find((p) => p.id === mismatchProviderId) ?? null
    : null;
  const missingRequiredKey =
    byok.provider !== "default" &&
    selectedByokMeta.requiresKey &&
    !byok.apiKey.trim();
  const missingModel = byok.provider !== "default" && !byok.model.trim();
  const byokDirty =
    byok.provider !== savedByokSnapshot.provider ||
    byok.apiKey.trim() !== savedByokSnapshot.apiKey.trim() ||
    byok.model.trim() !== savedByokSnapshot.model.trim() ||
    byok.baseUrl.trim() !== savedByokSnapshot.baseUrl.trim() ||
    byok.sarvamApiKey.trim() !== savedByokSnapshot.sarvamApiKey.trim();
  const canSaveByok =
    !byokVerifying &&
    !missingRequiredKey &&
    !missingModel &&
    !mismatchInfo;

  const updateByokDraft = (updater: (prev: ByokConfig) => ByokConfig) => {
    setByokError(null);
    setByokVerifiedMsg(null);
    setByok(updater);
  };

  const handleSelectByokProvider = (provider: ByokProvider) => {
    if (!isAuthenticated) {
      openAuthModal("signup", GUEST_MESSAGES.byokRequired);
      return;
    }
    const meta = BYOK_PROVIDERS.find((p) => p.id === provider);
    updateByokDraft((prev) => ({
      ...prev,
      provider,
      model: meta?.defaultModel ?? "",
      baseUrl: meta?.defaultBaseUrl ?? "",
    }));
  };

  const handleSwitchToDetectedProvider = (targetProvider: ByokProvider) => {
    if (!isAuthenticated) {
      openAuthModal("signup", GUEST_MESSAGES.byokRequired);
      return;
    }
    const meta = BYOK_PROVIDERS.find((p) => p.id === targetProvider);
    updateByokDraft((prev) => ({
      ...prev,
      provider: targetProvider,
      model: meta?.defaultModel ?? "",
      baseUrl: meta?.defaultBaseUrl ?? "",
    }));
  };

  const handleSaveByok = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      openAuthModal("signup", GUEST_MESSAGES.byokRequired);
      return;
    }
    setByokError(null);
    setByokVerifiedMsg(null);

    if (missingRequiredKey) {
      setByokError(`Please enter your ${selectedByokMeta.label} API key before saving.`);
      return;
    }
    if (mismatchInfo) {
      setByokError(
        mismatchInfo.reason ||
          `API key mismatch: this looks like a ${mismatchInfo.label} key, not ${selectedByokMeta.label}.`
      );
      return;
    }
    if (missingModel) {
      setByokError("Please enter a valid model name.");
      return;
    }

    const cleaned: ByokConfig = {
      ...byok,
      apiKey: byok.apiKey.trim(),
      model: byok.model.trim(),
      baseUrl: byok.baseUrl.trim(),
      sarvamApiKey: byok.sarvamApiKey.trim(),
    };

    let verifiedMessage: string | null = null;
    if (cleaned.provider !== "default" || cleaned.sarvamApiKey.length > 0) {
      setByokVerifying(true);
      try {
        const res = await verifyByokCredentials({
          provider: cleaned.provider,
          api_key: cleaned.apiKey,
          model: cleaned.model,
          base_url: cleaned.baseUrl,
          sarvam_api_key: cleaned.sarvamApiKey,
        });
        verifiedMessage = res.message;
      } catch (err) {
        if (err instanceof ApiClientError && (err.statusCode === 401 || err.code === "AUTH_REQUIRED")) {
          openAuthModal("signup", err.message || GUEST_MESSAGES.byokRequired);
          setByokVerifying(false);
          return;
        }
        setByokError(
          err instanceof Error
            ? err.message
            : "Could not verify your API key with the selected provider."
        );
        setByokVerifying(false);
        return;
      }
      setByokVerifying(false);
    }

    saveByokConfig(cleaned);
    setByok(cleaned);
    setSavedByokSnapshot(cleaned);
    setByokVerifiedMsg(verifiedMessage);
    setByokNotice("saved");
    setTimeout(() => setByokNotice(null), 2500);
  };

  const handleResetByok = () => {
    clearByokConfig();
    setByokError(null);
    setByokVerifiedMsg(null);
    setByok({ ...DEFAULT_BYOK_CONFIG });
    setSavedByokSnapshot({ ...DEFAULT_BYOK_CONFIG });
    setByokNotice("reset");
    setTimeout(() => setByokNotice(null), 2200);
  };

  const handleWaitlistClick = async () => {
    if (!user?.email) {
      openAuthModal("login");
      return;
    }
    setWaitlistLoading(true);
    try {
      const res = await joinProWaitlist(user.email, user.name);
      setOnWaitlist(true);
      setWaitlistPos(res.position);
      setWaitlistMsg(res.message);
      setWaitlistNotice(true);
      setTimeout(() => setWaitlistNotice(false), 8000);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setWaitlistMsg(err.message);
      }
    } finally {
      setWaitlistLoading(false);
    }
  };

  const getInitials = (name: string) => getUserInitials(name);

  return (
    <AppShell pageTitle="Settings & Preferences" pipelineStatus={status}>
      <main className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          {/* Header Title */}
          <div>
            <h2 className="font-display font-semibold text-xl text-[var(--text-primary)]">
              SAMVAD Settings
            </h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Manage your personal account, research preferences, subscription tier, and system diagnostics.
            </p>
          </div>

          {/* Settings Tabs (ChatGPT & Gemini style) */}
          <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] pb-2 overflow-x-auto">
            <button
              type="button"
              onClick={() => handleTabChange("general")}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "general"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              General & UI
            </button>
            <button
              type="button"
              onClick={() => handleTabChange("account")}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "account"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              Account & Profile
            </button>
            <button
              type="button"
              onClick={() => handleTabChange("plan")}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "plan"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              Subscription & Plan
            </button>
            <button
              type="button"
              onClick={() => handleTabChange("diagnostics")}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "diagnostics"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              Backend & Models
            </button>
          </div>

          {/* TAB 1: GENERAL & UI */}
          {activeTab === "general" && (
            <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] overflow-hidden">
              <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)]/30">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
                    <SlidersIcon className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-display font-semibold text-[var(--text-primary)]">
                      Interface Preferences
                    </h3>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                      Customize appearance and default research behavior for this browser.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {savedNotice && (
                    <span className="inline-flex items-center gap-1 text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[var(--status-success)]/30">
                      <CheckCircleIcon className="w-3 h-3" />
                      Saved
                    </span>
                  )}
                  <span className="inline-flex items-center text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full bg-[var(--bg-panel)] text-[var(--text-muted)] border border-[var(--border-default)]">
                    Browser Local
                  </span>
                </div>
              </div>

              <div className="divide-y divide-[var(--border-subtle)]">
                {/* Color Theme */}
                <div className="px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[var(--bg-surface)]/20 transition-colors">
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Color Theme
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      Switch between dark research terminal and clean light mode.
                    </p>
                  </div>
                  <div className="inline-flex rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-default)] p-1 gap-0.5">
                    {(["dark", "light"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setTheme(mode)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer ${
                          theme === mode
                            ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {mode === "dark" ? (
                          <MoonIcon className="w-3.5 h-3.5" />
                        ) : (
                          <SunIcon className="w-3.5 h-3.5" />
                        )}
                        <span>{mode}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Default Retrieval Strategy */}
                <div className="px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[var(--bg-surface)]/20 transition-colors">
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Default Retrieval Strategy
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      Initial retrieval mode selected in the Research Workspace composer.
                    </p>
                  </div>
                  <select
                    value={defaultStrategy}
                    onChange={(e) =>
                      savePrefs(
                        e.target.value as RetrieverStrategy,
                        autoOpenInspector
                      )
                    }
                    className="px-3.5 py-2 rounded-xl text-xs font-mono-tech bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-default)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)] cursor-pointer transition-all"
                  >
                    <option value="hybrid">hybrid (RRF)</option>
                    <option value="dense">dense</option>
                    <option value="lexical">lexical (BM25)</option>
                  </select>
                </div>

                {/* Auto-Open Evidence Inspector Toggle */}
                <div className="px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[var(--bg-surface)]/20 transition-colors">
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Auto-Open Evidence Inspector
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      Open the right Evidence drawer automatically when passages are retrieved.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoOpenInspector}
                    onClick={() =>
                      savePrefs(defaultStrategy, !autoOpenInspector)
                    }
                    className="inline-flex items-center gap-2.5 cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-full"
                  >
                    <span
                      className={`text-[11px] font-mono-tech transition-colors ${
                        autoOpenInspector ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {autoOpenInspector ? "On" : "Off"}
                    </span>
                    <span
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                        autoOpenInspector
                          ? "bg-[var(--accent)] border-[var(--accent)]"
                          : "bg-[var(--bg-canvas)] border-[var(--border-strong)]"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full transition-transform ${
                          autoOpenInspector
                            ? "translate-x-5.5 bg-[var(--accent-fg)]"
                            : "translate-x-1 bg-[var(--text-muted)] group-hover:bg-[var(--text-secondary)]"
                        }`}
                      />
                    </span>
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* TAB 2: ACCOUNT & PROFILE */}
          {activeTab === "account" && (
            <div className="space-y-6">
              {/* Profile Card */}
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] overflow-hidden">
                {/* Header */}
                <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)]/30">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl border border-[var(--brand-mint-border)] bg-[var(--brand-mint-soft)] text-[var(--brand-mint)] flex items-center justify-center shrink-0 mt-0.5">
                      <UserIcon className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-display font-semibold text-[var(--text-primary)]">
                        Personal Account
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                        Manage your profile identity, display name, and sign-in method.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {nameSaved && (
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[var(--status-success)]/30">
                        <CheckCircleIcon className="w-3 h-3" />
                        Saved
                      </span>
                    )}
                    <span className="inline-flex items-center text-[10.5px] font-mono-tech uppercase tracking-wider px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]">
                      Free Plan
                    </span>
                  </div>
                </div>

                {!authReady ? (
                  <div className="p-5 sm:p-6 space-y-5" aria-busy="true" aria-label="Loading account">
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4 sm:p-5 flex items-center gap-4">
                      <div className="w-14 h-14 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shrink-0" />
                      <div className="space-y-2 flex-1">
                        <div className="h-4 w-36 rounded bg-[var(--bg-surface)]" />
                        <div className="h-3 w-48 rounded bg-[var(--bg-surface)]" />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                      <div className="lg:col-span-7 h-10 rounded-xl bg-[var(--bg-surface)]" />
                      <div className="lg:col-span-5 h-10 rounded-xl bg-[var(--bg-surface)]" />
                    </div>
                  </div>
                ) : user ? (
                  <div className="p-5 sm:p-6 space-y-6">
                    {/* Identity Banner */}
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-4 min-w-0">
                        <div className="w-14 h-14 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center font-display font-bold text-xl shrink-0">
                          {getInitials(user.name)}
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-display font-semibold text-base sm:text-lg text-[var(--text-primary)] truncate">
                              {user.name}
                            </span>
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-mono-tech border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]">
                              {userHasPassword && isGoogleLinked
                                ? "Email + Google"
                                : user.provider === "google"
                                ? "Google OAuth"
                                : "Email / Password"}
                            </span>
                          </div>
                          <div className="text-xs sm:text-[13px] text-[var(--text-secondary)] truncate">
                            {user.email}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={handleCopyUserId}
                        title="Click to copy User ID"
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)] text-[11px] font-mono-tech text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer shrink-0"
                      >
                        <span className="opacity-70">ID:</span>
                        <span>{user.id}</span>
                        {idCopied && (
                          <span className="text-[var(--status-success)] font-semibold">Copied</span>
                        )}
                      </button>
                    </div>

                    {/* Display Name + Connected Provider */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                      <div className="lg:col-span-7 space-y-2">
                        <label
                          htmlFor="settings-display-name"
                          className="block text-xs font-medium text-[var(--text-secondary)]"
                        >
                          Display Name
                        </label>
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                          <input
                            id="settings-display-name"
                            type="text"
                            value={editName}
                            onChange={(e) => {
                              setNameError(null);
                              setEditName(e.target.value);
                            }}
                            className="flex-1 text-xs sm:text-[13px] px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)] transition-all"
                            placeholder="Your full name"
                          />
                          <button
                            type="button"
                            onClick={handleSaveName}
                            disabled={!editName.trim() || editName.trim() === user.name}
                            className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                          >
                            Save Changes
                          </button>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)]">
                          Shown across your workspace sidebar, avatar initials, and shared links.
                        </p>
                        {nameError && (
                          <p className="text-xs text-[var(--status-error)]">{nameError}</p>
                        )}
                      </div>

                      <div className="lg:col-span-5 space-y-2">
                        <p className="text-xs font-medium text-[var(--text-secondary)]">
                          Sign-In Provider
                        </p>
                        <div className="p-3.5 rounded-xl bg-[var(--bg-canvas)]/55 border border-[var(--border-subtle)] flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-lg bg-[var(--bg-panel)] flex items-center justify-center border border-[var(--border-default)] shrink-0">
                              <GoogleMiniIcon className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <span className="text-xs font-medium text-[var(--text-primary)] block">
                                Google Account
                              </span>
                              <span className="text-[11px] text-[var(--text-muted)] truncate block">
                                {isGoogleLinked ? user.email : "Not linked yet"}
                              </span>
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-mono-tech px-2 py-0.5 rounded-full border shrink-0 ${
                              isGoogleLinked
                                ? "bg-[var(--status-success-soft)] text-[var(--status-success)] border-[var(--status-success)]/30"
                                : "bg-[var(--bg-panel)] text-[var(--text-muted)] border-[var(--border-default)]"
                            }`}
                          >
                            {isGoogleLinked ? "Connected" : "Optional"}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Footer actions */}
                    <div className="pt-4 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => openAuthModal("login")}
                        className="text-xs text-[var(--accent)] hover:text-[var(--accent-hover)] font-medium transition-colors cursor-pointer"
                      >
                        Switch Account / Sign In with Another Email &rarr;
                      </button>

                      <button
                        type="button"
                        onClick={logout}
                        className="px-3.5 py-2 rounded-xl text-xs font-semibold text-[var(--status-error)] bg-[var(--status-error)]/8 hover:bg-[var(--status-error)]/15 border border-[var(--status-error)]/30 transition-colors cursor-pointer"
                      >
                        Sign Out
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-10 px-6 space-y-3">
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                      You are currently browsing in guest mode. Sign in to save your workspace and manage account security.
                    </p>
                    <button
                      type="button"
                      onClick={() => openAuthModal("login")}
                      className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                    >
                      Sign In or Create Account
                    </button>
                  </div>
                )}
              </section>

              {/* Account Password — Set or Change */}
              {user && (
                <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] overflow-hidden">
                  {/* Card Header */}
                  <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)]/30">
                    <div className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
                        <LockIcon className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-display font-semibold text-[var(--text-primary)]">
                          {userHasPassword ? "Account Password" : "Set Account Password"}
                        </h3>
                        <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                          {userHasPassword
                            ? "Protects email sign-in and is required to confirm permanent account deletion."
                            : "Set a SAMVAD password to enable email sign-in and password-protected account deletion."}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full border shrink-0 ${
                        userHasPassword
                          ? "bg-[var(--status-success-soft)] text-[var(--status-success)] border-[var(--status-success)]/30"
                          : "bg-[var(--status-warning-soft)] text-[var(--status-warning)] border-[var(--status-warning)]/30"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          userHasPassword ? "bg-[var(--status-success)]" : "bg-[var(--status-warning)]"
                        }`}
                      />
                      {userHasPassword ? "Password Set" : "Not Set Yet"}
                    </span>
                  </div>

                  <div className="p-5 sm:p-6">
                    {!token ? (
                      <div className="rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-4 py-3 text-xs text-[var(--text-primary)] flex flex-wrap items-center justify-between gap-2">
                        <span>Sign in with your account to manage your password.</span>
                        <button
                          type="button"
                          onClick={() => openAuthModal("login")}
                          className="px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-[var(--accent)] text-[var(--accent-fg)] cursor-pointer hover:bg-[var(--accent-hover)] transition-colors"
                        >
                          Sign In Now
                        </button>
                      </div>
                    ) : (
                      <form
                        onSubmit={handleSavePassword}
                        className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
                      >
                        {/* Left column: Strict 2-step Password inputs */}
                        <div className="lg:col-span-7 space-y-4">
                          {userHasPassword && (
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <label
                                  htmlFor="settings-current-pw"
                                  className="text-xs font-medium text-[var(--text-secondary)]"
                                >
                                  1. Current Password
                                </label>
                                {currentPwVerified ? (
                                  <div className="flex items-center gap-2">
                                    <span className="inline-flex items-center gap-1 text-[10.5px] font-mono-tech text-[var(--status-success)]">
                                      <CheckCircleIcon className="w-3 h-3" />
                                      Verified
                                    </span>
                                    <button
                                      type="button"
                                      onClick={handleResetPasswordStep}
                                      className="text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <span className="text-[10.5px] font-mono-tech text-[var(--text-muted)]">
                                    Step 1 of 2
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-col sm:flex-row gap-2.5">
                                <div className="relative flex-1">
                                  <input
                                    id="settings-current-pw"
                                    type={showCurrentPw ? "text" : "password"}
                                    autoComplete="current-password"
                                    disabled={currentPwVerified || verifyingCurrentPw}
                                    value={currentPw}
                                    onChange={(e) => {
                                      setPwError(null);
                                      setPwSaved(false);
                                      setCurrentPw(e.target.value);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" && !currentPwVerified) {
                                        e.preventDefault();
                                        void handleVerifyCurrentPassword();
                                      }
                                    }}
                                    placeholder="Enter your current password"
                                    className="w-full text-xs sm:text-[13px] px-3.5 py-2.5 pr-10 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)] disabled:opacity-65 disabled:cursor-not-allowed transition-all"
                                  />
                                  {!currentPwVerified && (
                                    <button
                                      type="button"
                                      onClick={() => setShowCurrentPw((v) => !v)}
                                      aria-label={showCurrentPw ? "Hide current password" : "Show current password"}
                                      title={showCurrentPw ? "Hide password" : "Show password"}
                                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                                    >
                                      {showCurrentPw ? (
                                        <PasswordEyeOffIcon className="w-4 h-4" />
                                      ) : (
                                        <PasswordEyeIcon className="w-4 h-4" />
                                      )}
                                    </button>
                                  )}
                                </div>

                                {!currentPwVerified && (
                                  <button
                                    type="button"
                                    onClick={handleVerifyCurrentPassword}
                                    disabled={verifyingCurrentPw || !currentPw}
                                    className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:border-[var(--accent-border)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                                  >
                                    {verifyingCurrentPw ? "Verifying..." : "Verify Password"}
                                  </button>
                                )}
                              </div>

                              {!currentPwVerified && (
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                  <span className="text-[11px] text-[var(--text-muted)]">
                                    Don&apos;t remember your current password?
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void handleForgotPasswordInSettings()}
                                    disabled={pwResetSending || pwResetCooldown > 0}
                                    className="text-[11px] font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] underline underline-offset-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
                                  >
                                    {pwResetSending
                                      ? "Sending reset link..."
                                      : pwResetCooldown > 0
                                      ? `Resend link in ${pwResetCooldown}s`
                                      : "Forgot password?"}
                                  </button>
                                </div>
                              )}

                              {pwResetNotice && (
                                <div className="rounded-xl border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-3.5 py-2.5 text-xs text-[var(--status-success)] flex items-start gap-2">
                                  <CheckCircleIcon className="w-4 h-4 shrink-0 mt-0.5" />
                                  <span className="leading-relaxed">{pwResetNotice}</span>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Step 2: Locked until current password is verified */}
                          <div
                            className={`space-y-3 transition-opacity ${
                              canEditNewPassword ? "opacity-100" : "opacity-55"
                            }`}
                          >
                            {userHasPassword && (
                              <div className="flex items-center justify-between gap-2 pt-1">
                                <span className="text-xs font-medium text-[var(--text-secondary)]">
                                  2. Set New Password
                                </span>
                                {!currentPwVerified ? (
                                  <span className="inline-flex items-center gap-1 text-[10.5px] font-mono-tech text-[var(--text-muted)]">
                                    <LockIcon className="w-3 h-3" />
                                    Locked until verified
                                  </span>
                                ) : (
                                  <span className="text-[10.5px] font-mono-tech text-[var(--accent)]">
                                    Unlocked
                                  </span>
                                )}
                              </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                              <div>
                                <label
                                  htmlFor="settings-new-pw"
                                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                                >
                                  New Password
                                </label>
                                <div className="relative">
                                  <input
                                    id="settings-new-pw"
                                    type={showNewPw ? "text" : "password"}
                                    autoComplete="new-password"
                                    disabled={!canEditNewPassword}
                                    value={newPw}
                                    onChange={(e) => {
                                      setPwError(null);
                                      setPwSaved(false);
                                      setNewPw(e.target.value);
                                    }}
                                    placeholder={
                                      canEditNewPassword ? "Min 8 characters" : "Verify current first"
                                    }
                                    className="w-full text-xs sm:text-[13px] px-3.5 py-2.5 pr-10 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)] disabled:cursor-not-allowed transition-all"
                                  />
                                  <button
                                    type="button"
                                    disabled={!canEditNewPassword}
                                    onClick={() => setShowNewPw((v) => !v)}
                                    aria-label={showNewPw ? "Hide new password" : "Show new password"}
                                    title={showNewPw ? "Hide password" : "Show password"}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed transition-colors cursor-pointer"
                                  >
                                    {showNewPw ? (
                                      <PasswordEyeOffIcon className="w-4 h-4" />
                                    ) : (
                                      <PasswordEyeIcon className="w-4 h-4" />
                                    )}
                                  </button>
                                </div>
                              </div>

                              <div>
                                <label
                                  htmlFor="settings-confirm-pw"
                                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                                >
                                  Confirm New Password
                                </label>
                                <div className="relative">
                                  <input
                                    id="settings-confirm-pw"
                                    type={showConfirmNewPw ? "text" : "password"}
                                    autoComplete="new-password"
                                    disabled={!canEditNewPassword}
                                    value={confirmNewPw}
                                    onChange={(e) => {
                                      setPwError(null);
                                      setPwSaved(false);
                                      setConfirmNewPw(e.target.value);
                                    }}
                                    placeholder={
                                      canEditNewPassword ? "Repeat new password" : "Verify current first"
                                    }
                                    className={`w-full text-xs sm:text-[13px] px-3.5 py-2.5 pr-10 rounded-xl bg-[var(--bg-surface)] border text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 disabled:cursor-not-allowed transition-all ${
                                      confirmNewPw.length > 0 && newPw !== confirmNewPw
                                        ? "border-[var(--status-error)]/60 focus:border-[var(--status-error)] focus:ring-[var(--status-error-soft)]"
                                        : pwMatches
                                        ? "border-[var(--status-success)]/50 focus:border-[var(--status-success)] focus:ring-[var(--status-success-soft)]"
                                        : "border-[var(--border-default)] focus:border-[var(--accent)] focus:ring-[var(--accent-soft)]"
                                    }`}
                                  />
                                  <button
                                    type="button"
                                    disabled={!canEditNewPassword}
                                    onClick={() => setShowConfirmNewPw((v) => !v)}
                                    aria-label={
                                      showConfirmNewPw
                                        ? "Hide confirm new password"
                                        : "Show confirm new password"
                                    }
                                    title={showConfirmNewPw ? "Hide password" : "Show password"}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed transition-colors cursor-pointer"
                                  >
                                    {showConfirmNewPw ? (
                                      <PasswordEyeOffIcon className="w-4 h-4" />
                                    ) : (
                                      <PasswordEyeIcon className="w-4 h-4" />
                                    )}
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>

                          {pwError && (
                            <div className="rounded-xl border border-[var(--status-error)]/30 bg-[var(--status-error-soft)] px-3.5 py-2.5 text-xs text-[var(--status-error)]">
                              {pwError}
                            </div>
                          )}

                          {pwSaved && (
                            <div className="rounded-xl border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-3.5 py-2.5 text-xs text-[var(--status-success)] flex items-center gap-2">
                              <CheckCircleIcon className="w-4 h-4 shrink-0" />
                              <span>
                                Password updated. A confirmation email has been sent and other active devices were signed out.
                              </span>
                            </div>
                          )}

                          <div className="pt-1 flex items-center gap-3">
                            <button
                              type="submit"
                              disabled={
                                pwLoading ||
                                !canEditNewPassword ||
                                !newPw ||
                                !confirmNewPw ||
                                newPw.length < 8 ||
                                newPw !== confirmNewPw
                              }
                              className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                            >
                              {pwLoading
                                ? "Updating..."
                                : userHasPassword
                                ? "Update Password"
                                : "Set Password"}
                            </button>
                          </div>
                        </div>

                        {/* Right column: Strength meter & checklist */}
                        <div className="lg:col-span-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4 space-y-3.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                              Password Strength
                            </span>
                            {newPw ? (
                              <span className={`text-[11px] font-mono-tech font-semibold ${pwStrengthMeta.text}`}>
                                {pwStrengthMeta.label}
                              </span>
                            ) : (
                              <span className="text-[11px] font-mono-tech text-[var(--text-muted)]">
                                —
                              </span>
                            )}
                          </div>

                          <div className="grid grid-cols-4 gap-1.5" aria-hidden="true">
                            {[1, 2, 3, 4].map((step) => (
                              <div
                                key={step}
                                className={`h-1.5 rounded-full transition-colors ${
                                  newPw && step <= pwStrengthScore
                                    ? pwStrengthMeta.color
                                    : "bg-[var(--border-default)]"
                                }`}
                              />
                            ))}
                          </div>

                          <ul className="space-y-2 pt-0.5 text-[11.5px]">
                            <li
                              className={`flex items-center gap-2 ${
                                pwHasMinLen ? "text-[var(--status-success)]" : "text-[var(--text-muted)]"
                              }`}
                            >
                              <CheckCircleIcon className="w-3.5 h-3.5 shrink-0" />
                              <span>At least 8 characters</span>
                            </li>
                            {userHasPassword && (
                              <li
                                className={`flex items-center gap-2 ${
                                  newPw && pwIsDifferent
                                    ? "text-[var(--status-success)]"
                                    : newPw && !pwIsDifferent
                                    ? "text-[var(--status-error)]"
                                    : "text-[var(--text-muted)]"
                                }`}
                              >
                                <CheckCircleIcon className="w-3.5 h-3.5 shrink-0" />
                                <span>Different from current password</span>
                              </li>
                            )}
                            <li
                              className={`flex items-center gap-2 ${
                                pwHasMixedCase && pwHasNumOrSym
                                  ? "text-[var(--status-success)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            >
                              <CheckCircleIcon className="w-3.5 h-3.5 shrink-0" />
                              <span>Upper, lower &amp; number/symbol</span>
                            </li>
                            <li
                              className={`flex items-center gap-2 ${
                                pwMatches
                                  ? "text-[var(--status-success)]"
                                  : confirmNewPw && !pwMatches
                                  ? "text-[var(--status-error)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            >
                              <CheckCircleIcon className="w-3.5 h-3.5 shrink-0" />
                              <span>Passwords match</span>
                            </li>
                          </ul>

                          <p className="pt-2 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] leading-relaxed">
                            Changing your password signs out other active devices and immediately
                            updates the password required for account deletion.
                          </p>
                        </div>
                      </form>
                    )}
                  </div>
                </section>
              )}

              {/* Danger Zone — GitHub-style Password-Confirmed Account Deletion */}
              {user && (
                <section className="rounded-2xl border border-[var(--status-error)]/35 bg-[var(--bg-panel)] overflow-hidden">
                  <div className="px-5 sm:px-6 py-4 border-b border-[var(--status-error)]/20 flex flex-wrap items-center justify-between gap-3 bg-[var(--status-error)]/6">
                    <div className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-xl border border-[var(--status-error)]/35 bg-[var(--status-error)]/12 text-[var(--status-error)] flex items-center justify-center shrink-0 mt-0.5">
                        <AlertTriangleIcon className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-display font-semibold text-[var(--status-error)]">
                          Danger Zone
                        </h3>
                        <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                          Irreversible account actions requiring password confirmation.
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex items-center text-[10.5px] font-mono-tech uppercase tracking-wider px-2.5 py-1 rounded-full bg-[var(--status-error)]/10 text-[var(--status-error)] border border-[var(--status-error)]/30 shrink-0">
                      Permanent
                    </span>
                  </div>

                  <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
                    <div className="space-y-2 max-w-xl">
                      <p className="text-xs sm:text-[13px] font-medium text-[var(--text-primary)]">
                        Delete your SAMVAD account
                      </p>
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        Permanently removes your profile, active sessions, uploaded documents, parsed chunks, and shared links. A confirmation email will be sent to{" "}
                        <span className="font-mono-tech text-[var(--text-primary)]">
                          {user.email}
                        </span>{" "}
                        after deletion.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeletePassword("");
                        setShowDeletePw(false);
                        setDeleteOpen(true);
                      }}
                      className="px-4 py-2.5 rounded-xl text-xs font-semibold text-[var(--status-error)] bg-[var(--status-error)]/10 hover:bg-[var(--status-error)] hover:text-white border border-[var(--status-error)]/40 transition-colors cursor-pointer shrink-0"
                    >
                      Delete Account
                    </button>
                  </div>

                  {deleteOpen && (
                    <div
                      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm animate-fade-in"
                      onClick={() => {
                        if (!deleteLoading) {
                          setDeleteOpen(false);
                          setDeletePassword("");
                          setDeleteError(null);
                        }
                      }}
                    >
                      <div
                        className="w-full max-w-md rounded-2xl border border-[var(--status-error)]/45 bg-[var(--bg-panel)] shadow-2xl overflow-hidden text-[var(--text-primary)]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between bg-[var(--status-error)]/5">
                          <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                            Delete account
                          </h4>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteOpen(false);
                              setDeletePassword("");
                              setDeleteError(null);
                            }}
                            className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            aria-label="Close"
                          >
                            &times;
                          </button>
                        </div>

                        <form onSubmit={handleDeleteAccount} className="p-5 space-y-4">
                          <div className="rounded-xl border border-[var(--status-error)]/30 bg-[var(--status-error)]/8 p-3.5 text-xs text-[var(--text-secondary)] leading-relaxed">
                            This will permanently delete{" "}
                            <strong className="text-[var(--text-primary)] font-mono-tech">
                              {user.email}
                            </strong>{" "}
                            and all associated documents, chunks, sessions, and links.{" "}
                            <strong className="text-[var(--status-error)]">
                              This action cannot be undone.
                            </strong>
                          </div>

                          {!token ? (
                            <div className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] flex flex-wrap items-center justify-between gap-2">
                              <span>Please sign in again to verify account ownership.</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteOpen(false);
                                  openAuthModal("login");
                                }}
                                className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--accent)] text-white cursor-pointer"
                              >
                                Sign In
                              </button>
                            </div>
                          ) : !userHasPassword ? (
                            <div className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] leading-relaxed">
                              This account does not have a password yet. Close this dialog and use{" "}
                              <strong>Set Account Password</strong> above first, then confirm deletion using that password.
                            </div>
                          ) : (
                            <div>
                              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                                Confirm your SAMVAD account password
                              </label>
                              <div className="relative">
                                <input
                                  type={showDeletePw ? "text" : "password"}
                                  autoFocus
                                  autoComplete="current-password"
                                  value={deletePassword}
                                  onChange={(e) => {
                                    setDeleteError(null);
                                    setDeletePassword(e.target.value);
                                  }}
                                  placeholder="Enter your account password"
                                  className="w-full px-3.5 py-2.5 pr-14 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-strong)] focus:border-[var(--status-error)] text-xs font-mono-tech text-[var(--text-primary)] outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowDeletePw((v) => !v)}
                                  aria-label={showDeletePw ? "Hide password" : "Show password"}
                                  title={showDeletePw ? "Hide password" : "Show password"}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                                >
                                  {showDeletePw ? (
                                    <PasswordEyeOffIcon className="w-4 h-4" />
                                  ) : (
                                    <PasswordEyeIcon className="w-4 h-4" />
                                  )}
                                </button>
                              </div>
                            </div>
                          )}

                          {deleteError && (
                            <p className="text-xs text-[var(--status-error)]">{deleteError}</p>
                          )}

                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteOpen(false);
                                setDeletePassword("");
                                setDeleteError(null);
                              }}
                              className="px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={
                                deleteLoading ||
                                !token ||
                                !userHasPassword ||
                                !deletePassword.trim()
                              }
                              className="px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--status-error)] text-white hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                            >
                              {deleteLoading ? "Deleting..." : "Delete this account"}
                            </button>
                          </div>
                        </form>
                      </div>
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {/* TAB 3: SUBSCRIPTION & PLAN */}
          {activeTab === "plan" && (
            <div className="space-y-6">
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] overflow-hidden">
                <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)]/30">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
                      <CreditCardIcon className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-display font-semibold text-[var(--text-primary)]">
                        Available Research Plans
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                        All accounts are enrolled in the comprehensive Free tier during preview.
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] shrink-0">
                    Preview Access
                  </span>
                </div>

                <div className="p-5 sm:p-6 space-y-5">
                  {(onWaitlist || waitlistNotice) && (
                    <div className="p-4 rounded-xl bg-[var(--accent-soft)]/35 border border-[var(--accent-border)] text-[var(--text-primary)] text-xs flex items-start gap-3">
                      <CheckCircleIcon className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                      <div className="flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-[var(--accent)]">
                            You&apos;re on the Early Access Waitlist
                          </span>
                          {waitlistPos && (
                            <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold">
                              Priority Queue #{waitlistPos}
                            </span>
                          )}
                        </div>
                        <p className="text-[var(--text-secondary)] leading-relaxed">
                          {waitlistMsg ||
                            `Your request for SAMVAD Pro early access is registered for ${user?.email || "your account"}. We will notify you by email when subscriptions open.`}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Free Plan (Active for all) */}
                    <div className="p-5 sm:p-6 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)]/12 flex flex-col justify-between gap-5">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-3">
                          <span className="font-display font-bold text-base text-[var(--text-primary)]">
                            SAMVAD Free
                          </span>
                          <span className="text-[10px] font-mono-tech px-2.5 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] font-semibold">
                            CURRENT PLAN
                          </span>
                        </div>
                        <div className="flex items-baseline gap-1.5 mb-1">
                          <span className="text-3xl font-bold font-display text-[var(--text-primary)]">
                            $0
                          </span>
                          <span className="text-xs text-[var(--text-muted)]">/ forever</span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] mb-5">
                          Active tier enabled for all verified researchers.
                        </p>
                        <ul className="text-xs text-[var(--text-secondary)] space-y-2.5">
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--status-success)] shrink-0 mt-0.5" />
                            <span>Daily free-tier access + unlimited with BYOK</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--status-success)] shrink-0 mt-0.5" />
                            <span>Native Indic Voice STT/TTS (Sarvam AI)</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--status-success)] shrink-0 mt-0.5" />
                            <span>Hybrid RRF (BM25 + dense vector search)</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--status-success)] shrink-0 mt-0.5" />
                            <span>Transparent clickable evidence citations</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--status-success)] shrink-0 mt-0.5" />
                            <span>Multi-format document ingestion (PDF, DOCX, TXT, MD)</span>
                          </li>
                        </ul>
                      </div>

                      <button
                        type="button"
                        disabled
                        className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[var(--bg-canvas)]/70 text-[var(--status-success)] border border-[var(--status-success)]/30 flex items-center justify-center gap-1.5 cursor-default select-none"
                      >
                        <CheckCircleIcon className="w-3.5 h-3.5" />
                        <span>Active Plan</span>
                      </button>
                    </div>

                    {/* Pro Plan (Upcoming Tier) */}
                    <div className="p-5 sm:p-6 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-canvas)]/50 hover:border-[var(--accent-border)] transition-colors flex flex-col justify-between gap-5">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-3">
                          <span className="font-display font-bold text-base text-[var(--text-primary)]">
                            SAMVAD Pro
                          </span>
                          <span className="text-[10px] font-mono-tech px-2.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold uppercase tracking-wider">
                            Coming Soon
                          </span>
                        </div>
                        <div className="flex items-baseline gap-1.5 mb-1">
                          <span className="text-3xl font-bold font-display text-[var(--text-primary)]">
                            $20
                          </span>
                          <span className="text-xs text-[var(--text-muted)]">/ month (planned)</span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] mb-5">
                          Heavy research workspace with priority compute and expanded limits.
                        </p>
                        <ul className="text-xs text-[var(--text-secondary)] space-y-2.5">
                          <li className="text-[var(--text-primary)] font-medium pb-0.5">
                            Everything in Free, plus:
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                            <span>Unlimited knowledge base documents</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                            <span>Deep multi-pass intensity reranking &amp; reasoning</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                            <span>Priority Sarvam Bulbul Indic voice synthesis</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                            <span>Custom domain embeddings &amp; SVD models</span>
                          </li>
                          <li className="flex items-start gap-2">
                            <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                            <span>Multi-turn research workspaces &amp; exports</span>
                          </li>
                        </ul>
                      </div>

                      <div>
                        <button
                          type="button"
                          onClick={handleWaitlistClick}
                          disabled={waitlistLoading || onWaitlist}
                          className={`w-full py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                            onWaitlist
                              ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] cursor-default"
                              : waitlistLoading
                              ? "bg-[var(--accent)]/80 text-[var(--accent-fg)] cursor-wait"
                              : "bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] cursor-pointer"
                          }`}
                        >
                          {waitlistLoading ? (
                            <>
                              <div className="w-3.5 h-3.5 border-2 border-[var(--accent-fg)]/30 border-t-[var(--accent-fg)] rounded-full animate-spin" />
                              <span>Joining Priority Waitlist...</span>
                            </>
                          ) : onWaitlist ? (
                            <>
                              <CheckCircleIcon className="w-3.5 h-3.5" />
                              <span>On Early Access Waitlist {waitlistPos ? `(#${waitlistPos})` : ""}</span>
                            </>
                          ) : (
                            <span>Notify Me When Pro Launches</span>
                          )}
                        </button>
                        <p className="mt-2.5 text-[10.5px] text-[var(--text-muted)] leading-relaxed text-center">
                          No charge today — joining the waitlist is free and does not start a subscription.
                          When Pro launches, plans renew monthly at the disclosed price until cancelled;
                          cancel anytime from Account &amp; Plan before the next billing date.{" "}
                          <a href="/terms" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-[var(--text-primary)]">
                            Terms
                          </a>
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: BACKEND & MODELS */}
          {activeTab === "diagnostics" && (
            <div className="space-y-6">
              {/* Bring Your Own Key (BYOK) — Unlimited Access */}
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] overflow-hidden">
                <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)]/30">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
                      <KeyIcon className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-display font-semibold text-[var(--text-primary)]">
                        Bring Your Own Key (BYOK)
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                        Connect your own API key or local endpoint. Keys stay in your browser (<code className="font-mono-tech text-[11px]">localStorage</code>) and are never stored on SAMVAD servers.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    {byokDirty && (
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full bg-[var(--status-warning-soft)] text-[var(--status-warning)] border border-[var(--status-warning)]/30">
                        Unsaved changes
                      </span>
                    )}
                    {byokNotice && (
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[var(--status-success)]/30">
                        <CheckCircleIcon className="w-3 h-3" />
                        {byokNotice === "saved" ? "Verified & Saved" : "Reset"}
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1.5 text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full border ${
                        isByokActive || isSarvamByokActive
                          ? "bg-[var(--status-success-soft)] text-[var(--status-success)] border-[var(--status-success)]/30"
                          : "bg-[var(--bg-panel)] text-[var(--text-muted)] border-[var(--border-default)]"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          isByokActive || isSarvamByokActive
                            ? "bg-[var(--status-success)]"
                            : "bg-[var(--text-muted)]"
                        }`}
                      />
                      {isByokActive
                        ? `Active: ${activeLlmDisplay.sidebarLabel}${isSarvamByokActive ? " + Voice" : ""}`
                        : isSarvamByokActive
                        ? "Voice BYOK Active"
                        : "SAMVAD Free Tier"}
                    </span>
                  </div>
                </div>

                <form onSubmit={handleSaveByok} className="p-5 sm:p-6 space-y-5">
                  {authReady && !isAuthenticated && (
                    <div className="rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)]/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <span className="text-[var(--text-primary)]">
                        Sign up or log in to verify and connect your own API keys (BYOK).
                      </span>
                      <button
                        type="button"
                        onClick={() => openAuthModal("signup", GUEST_MESSAGES.byokRequired)}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer shrink-0"
                      >
                        Sign up / Log in
                      </button>
                    </div>
                  )}
                  {/* Provider Selector Grid */}
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2.5">
                      Select LLM Provider
                    </label>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                      {BYOK_PROVIDERS.map((p) => {
                        const selected = byok.provider === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => handleSelectByokProvider(p.id)}
                            className={`text-left px-3 py-2.5 rounded-xl border transition-colors cursor-pointer ${
                              selected
                                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]"
                                : "bg-[var(--bg-canvas)]/55 border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-xs font-semibold truncate">
                                {p.label}
                              </span>
                              <span
                                className={`text-[9px] font-mono-tech px-1.5 py-0.5 rounded uppercase shrink-0 ${
                                  selected
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                                    : "bg-[var(--bg-panel)] text-[var(--text-muted)] border border-[var(--border-subtle)]"
                                }`}
                              >
                                {p.badge}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Provider Credentials & Model Inputs */}
                  {byok.provider !== "default" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                          {selectedByokMeta.label} API Key{" "}
                          <span className="text-[var(--text-muted)] font-normal">
                            {selectedByokMeta.requiresKey ? "(Required)" : "(Optional)"}
                          </span>
                        </label>
                        <div className="relative">
                          <input
                            type={showLlmKey ? "text" : "password"}
                            value={byok.apiKey}
                            onChange={(e) =>
                              updateByokDraft((prev) => ({ ...prev, apiKey: e.target.value }))
                            }
                            placeholder={selectedByokMeta.keyPlaceholder}
                            autoComplete="off"
                            className={`w-full px-3.5 py-2.5 pr-10 rounded-xl bg-[var(--bg-surface)] border text-xs font-mono-tech text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:ring-2 transition-all ${
                              mismatchInfo
                                ? "border-[var(--status-error)] focus:border-[var(--status-error)] focus:ring-[var(--status-error-soft)]"
                                : "border-[var(--border-default)] focus:border-[var(--accent)] focus:ring-[var(--accent-soft)]"
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => setShowLlmKey((v) => !v)}
                            aria-label={showLlmKey ? "Hide API key" : "Show API key"}
                            title={showLlmKey ? "Hide key" : "Show key"}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                          >
                            {showLlmKey ? (
                              <PasswordEyeOffIcon className="w-4 h-4" />
                            ) : (
                              <PasswordEyeIcon className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                          Model Name
                        </label>
                        <input
                          type="text"
                          value={byok.model}
                          onChange={(e) =>
                            updateByokDraft((prev) => ({ ...prev, model: e.target.value }))
                          }
                          placeholder={selectedByokMeta.defaultModel || "model-id"}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] text-xs font-mono-tech text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-all"
                        />
                      </div>

                      {selectedByokMeta.showBaseUrl && (
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                            OpenAI-Compatible Base URL
                          </label>
                          <input
                            type="url"
                            value={byok.baseUrl}
                            onChange={(e) =>
                              updateByokDraft((prev) => ({ ...prev, baseUrl: e.target.value }))
                            }
                            placeholder={selectedByokMeta.defaultBaseUrl}
                            className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] text-xs font-mono-tech text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-all"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Optional Voice Key (Sarvam AI) */}
                  <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2">
                    <label className="block text-xs font-medium text-[var(--text-secondary)]">
                      Optional Voice Key — Sarvam AI (STT / TTS)
                    </label>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      Leave blank to use SAMVAD&apos;s built-in Indic voice quota, or add your own Sarvam AI key for unlimited voice queries.
                    </p>
                    <div className="relative">
                      <input
                        type={showSarvamKey ? "text" : "password"}
                        value={byok.sarvamApiKey}
                        onChange={(e) =>
                          updateByokDraft((prev) => ({
                            ...prev,
                            sarvamApiKey: e.target.value,
                          }))
                        }
                        placeholder="Optional sk_... (Sarvam AI subscription key)"
                        autoComplete="off"
                        className="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] text-xs font-mono-tech text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-all"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSarvamKey((v) => !v)}
                        aria-label={showSarvamKey ? "Hide Sarvam API key" : "Show Sarvam API key"}
                        title={showSarvamKey ? "Hide key" : "Show key"}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        {showSarvamKey ? (
                          <PasswordEyeOffIcon className="w-4 h-4" />
                        ) : (
                          <PasswordEyeIcon className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Validation / Mismatch / Verification Feedback */}
                  {mismatchInfo && (
                    <div className="rounded-xl border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-[var(--text-primary)]">
                        {mismatchInfo.reason ? (
                          mismatchInfo.reason
                        ) : (
                          <>
                            Key mismatch: this looks like a{" "}
                            <strong className="text-[var(--status-warning)]">{mismatchInfo.label}</strong> key, not{" "}
                            <strong>{selectedByokMeta.label}</strong>.
                          </>
                        )}
                      </span>
                      {mismatchProviderId && mismatchMeta && (
                        <button
                          type="button"
                          onClick={() => handleSwitchToDetectedProvider(mismatchProviderId)}
                          className="px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                        >
                          Switch to {mismatchMeta.label}
                        </button>
                      )}
                    </div>
                  )}

                  {!mismatchInfo && missingRequiredKey && (
                    <p className="text-[11px] font-mono-tech text-[var(--status-warning)]">
                      * Enter your {selectedByokMeta.label} API key to enable and save this provider.
                    </p>
                  )}

                  {byokVerifiedMsg && (
                    <div className="rounded-xl border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-4 py-3 text-xs text-[var(--status-success)] flex items-center gap-2">
                      <CheckCircleIcon className="w-4 h-4 shrink-0" />
                      <span>{byokVerifiedMsg}</span>
                    </div>
                  )}

                  {byokError && (
                    <div className="rounded-xl border border-[var(--status-error)]/30 bg-[var(--status-error-soft)] px-4 py-3 text-xs text-[var(--status-error)]">
                      {byokError}
                    </div>
                  )}

                  {/* Save / Reset Controls */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[var(--border-subtle)]">
                    <button
                      type="button"
                      onClick={handleResetByok}
                      className="px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-default)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                    >
                      Reset to SAMVAD Free
                    </button>
                    <button
                      type="submit"
                      disabled={!canSaveByok}
                      className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {byokVerifying
                        ? "Verifying Key..."
                        : byok.provider === "default" && byok.sarvamApiKey.trim().length > 0
                        ? "Verify & Save Voice Key"
                        : byok.provider === "default"
                        ? "Save BYOK Settings"
                        : "Verify & Save BYOK"}
                    </button>
                  </div>
                </form>
              </section>

              {/* Live Backend Configuration Readout */}
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] overflow-hidden">
                <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)]/30">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl border border-[var(--brand-mint-border)] bg-[var(--brand-mint-soft)] text-[var(--brand-mint)] flex items-center justify-center shrink-0 mt-0.5">
                      <ActivityIcon className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-display font-semibold text-[var(--text-primary)]">
                        Live Backend Diagnostics
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                        Real-time runtime status reported by the FastAPI server.
                      </p>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full border shrink-0 ${
                      health
                        ? "bg-[var(--status-success-soft)] text-[var(--status-success)] border-[var(--status-success)]/30"
                        : "bg-[var(--status-error-soft)] text-[var(--status-error)] border-[var(--status-error)]/30"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        health ? "bg-[var(--status-success)]" : "bg-[var(--status-error)]"
                      }`}
                    />
                    {health ? "Connected" : "Offline"}
                  </span>
                </div>

                <div className="p-5 sm:p-6 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono-tech">
                  <div className="rounded-xl bg-[var(--bg-canvas)]/55 border border-[var(--border-subtle)] px-4 py-3 flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Service</span>
                    <span className="text-[var(--text-primary)] truncate">
                      {health ? `${health.service} v${health.version}` : "Unavailable"}
                    </span>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-canvas)]/55 border border-[var(--border-subtle)] px-4 py-3 flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Environment</span>
                    <span className="text-[var(--text-primary)]">
                      {health?.environment ?? "—"}
                    </span>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-canvas)]/55 border border-[var(--border-subtle)] px-4 py-3 flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Embeddings</span>
                    <span className="text-[var(--text-primary)] truncate">
                      {status
                        ? `${status.embedding_provider} (${status.embedding_dimension}d)`
                        : "—"}
                    </span>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-canvas)]/55 border border-[var(--border-subtle)] px-4 py-3 flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">LLM Generator</span>
                    <span
                      className={`truncate ${
                        activeLlmDisplay.configured
                          ? "text-[var(--status-success)]"
                          : "text-[var(--status-warning)]"
                      }`}
                    >
                      {activeLlmDisplay.configured
                        ? `${activeLlmDisplay.providerId}:${activeLlmDisplay.modelName}`
                        : "unconfigured"}
                    </span>
                  </div>
                </div>
              </section>

              {/* Honest .env Configuration Instructions */}
              <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] overflow-hidden">
                <div className="px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)]/30">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] flex items-center justify-center shrink-0 mt-0.5">
                      <TerminalIcon className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-display font-semibold text-[var(--text-primary)]">
                        Self-Hosting LLM Configuration
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                        Configure server-wide defaults inside{" "}
                        <code className="font-mono-tech px-1 py-0.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)]">
                          backend/.env
                        </code>
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center text-[10.5px] font-mono-tech px-2.5 py-1 rounded-full bg-[var(--bg-panel)] text-[var(--text-muted)] border border-[var(--border-default)] shrink-0">
                    env
                  </span>
                </div>

                <div className="p-5 sm:p-6 space-y-3">
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    SAMVAD never simulates or fabricates LLM completions. Add one of the provider blocks below and restart the backend server:
                  </p>
                  <pre className="rounded-xl bg-[var(--bg-canvas)]/70 border border-[var(--border-subtle)] p-4 text-[11px] font-mono-tech text-[var(--text-primary)] overflow-x-auto leading-relaxed">
{`# Option A: Local Ollama (free, offline)
LLM_PROVIDER=ollama
LLM_BASE_URL=http://localhost:11434/v1
LLM_MODEL=llama3.2

# Option B: Google Gemini API (Currently Active: gemini-3.5-flash-lite)
LLM_PROVIDER=gemini
LLM_MODEL=gemini-3.5-flash-lite
LLM_API_KEY=your-gemini-api-key

# Option C: OpenAI / OpenAI-compatible API
LLM_PROVIDER=openai
LLM_MODEL=gpt-4o-mini
LLM_API_KEY=your-openai-api-key`}
                  </pre>
                </div>
              </section>
            </div>
          )}
        </div>
      </main>
    </AppShell>
  );
}

function GoogleMiniIcon({ className }: { className?: string }) {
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

function LockIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function PasswordEyeIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function PasswordEyeOffIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
      <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
      <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
      <path d="m2 2 20 20" />
    </svg>
  );
}

function CheckCircleIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function UserIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

function AlertTriangleIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

function SlidersIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="4" y1="21" x2="4" y2="14" />
      <line x1="4" y1="10" x2="4" y2="3" />
      <line x1="12" y1="21" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12" y2="3" />
      <line x1="20" y1="21" x2="20" y2="16" />
      <line x1="20" y1="12" x2="20" y2="3" />
      <line x1="2" y1="14" x2="6" y2="14" />
      <line x1="10" y1="8" x2="14" y2="8" />
      <line x1="18" y1="16" x2="22" y2="16" />
    </svg>
  );
}

function SunIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

function MoonIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

function CreditCardIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <line x1="2" y1="10" x2="22" y2="10" />
    </svg>
  );
}

function KeyIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="7.5" cy="15.5" r="5.5" />
      <path d="m21 2-9.6 9.6" />
      <path d="m15.5 7.5 3 3L22 7l-3-3" />
    </svg>
  );
}

function ActivityIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
    </svg>
  );
}

function TerminalIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </svg>
  );
}
