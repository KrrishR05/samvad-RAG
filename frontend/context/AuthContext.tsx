"use client";

import React, {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import type {
  GoogleAuthPayload,
  LoginPayload,
  ProfileUpdatePayload,
  SignupPayload,
  User,
} from "@/types/auth";
import {
  deleteUserAccount,
  getCurrentUser,
  loginUser,
  loginWithGoogle as apiLoginWithGoogle,
  logoutUser,
  setUserPassword,
  signupUser,
  updateUserProfile,
} from "@/lib/api/auth";
import { ApiClientError } from "@/lib/api/client";

const TOKEN_KEY = "samvad_auth_token";
const USER_KEY = "samvad_auth_user";
const LOGGED_OUT_KEY = "samvad_explicit_logout";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function syncAuthBootAttributes(nextUser: User | null): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (nextUser && typeof nextUser.name === "string" && nextUser.name.trim()) {
    const cleanName = nextUser.name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    const parts = cleanName.split(/\s+/).filter(Boolean);
    const initials =
      parts.length > 1
        ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
        : parts[0]
        ? parts[0][0].toUpperCase()
        : "?";
    root.setAttribute("data-auth", "in");
    root.style.setProperty("--samvad-user-name", JSON.stringify(cleanName));
    root.style.setProperty("--samvad-user-initials", JSON.stringify(initials));
  } else {
    root.removeAttribute("data-auth");
    root.style.removeProperty("--samvad-user-name");
    root.style.removeProperty("--samvad-user-initials");
  }
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  isReady: boolean;
  isAuthenticated: boolean;
  isAuthModalOpen: boolean;
  authModalMode: "login" | "signup";
  authModalReason: string | null;
  openAuthModal: (mode?: "login" | "signup", reason?: string) => void;
  closeAuthModal: () => void;
  login: (credentials: LoginPayload) => Promise<void>;
  signup: (credentials: SignupPayload) => Promise<{ requiresVerification: boolean; message: string }>;
  loginWithGoogle: (payload: GoogleAuthPayload) => Promise<void>;
  applySession: (token: string, user: User) => void;
  logout: () => void;
  updateProfile: (data: ProfileUpdatePayload) => Promise<void>;
  setPassword: (payload: { current_password?: string; new_password: string; confirm_password?: string }) => Promise<void>;
  deleteAccount: (payload: { password?: string; confirm_text?: string }) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isReady, setIsReady] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<"login" | "signup">("login");
  const [authModalReason, setAuthModalReason] = useState<string | null>(null);

  useIsomorphicLayoutEffect(() => {
    // Restore only a real persisted session from localStorage (never flash a default user)
    try {
      if (localStorage.getItem(LOGGED_OUT_KEY) === "true") {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setUser(null);
        syncAuthBootAttributes(null);
        setIsLoading(false);
        setIsReady(true);
        return;
      }

      const storedToken = localStorage.getItem(TOKEN_KEY);
      const storedUser = localStorage.getItem(USER_KEY);

      if (storedUser && storedToken) {
        const parsedUser = JSON.parse(storedUser);
        setUser(parsedUser);
        setToken(storedToken);
        syncAuthBootAttributes(parsedUser);
        // Validate token against live backend; clear session on 401 expiry/revocation
        getCurrentUser(storedToken)
          .then((verified) => {
            setUser(verified);
            syncAuthBootAttributes(verified);
            localStorage.setItem(USER_KEY, JSON.stringify(verified));
          })
          .catch((err: unknown) => {
            if (err instanceof ApiClientError && err.statusCode === 401) {
              setToken(null);
              setUser(null);
              syncAuthBootAttributes(null);
              localStorage.removeItem(TOKEN_KEY);
              localStorage.removeItem(USER_KEY);
              localStorage.setItem(LOGGED_OUT_KEY, "true");
            }
          });
      } else {
        // Remove any legacy auto-seeded default demo user without a session token
        if (storedUser) {
          localStorage.removeItem(USER_KEY);
        }
        setUser(null);
        syncAuthBootAttributes(null);
      }
    } catch {
      setUser(null);
      syncAuthBootAttributes(null);
    } finally {
      setIsLoading(false);
      setIsReady(true);
    }
  }, []);

  const openAuthModal = (mode: "login" | "signup" = "login", reason?: string) => {
    setAuthModalMode(mode);
    setAuthModalReason(reason ?? null);
    setIsAuthModalOpen(true);
  };

  const closeAuthModal = () => {
    setIsAuthModalOpen(false);
    setAuthModalReason(null);
  };

  const login = async (credentials: LoginPayload) => {
    setIsLoading(true);
    try {
      localStorage.removeItem(LOGGED_OUT_KEY);
      const resp = await loginUser(credentials);
      setUser(resp.user);
      setToken(resp.token);
      syncAuthBootAttributes(resp.user);
      localStorage.setItem(TOKEN_KEY, resp.token);
      localStorage.setItem(USER_KEY, JSON.stringify(resp.user));
      closeAuthModal();
    } finally {
      setIsLoading(false);
    }
  };

  const signup = async (
    credentials: SignupPayload
  ): Promise<{ requiresVerification: boolean; message: string }> => {
    setIsLoading(true);
    try {
      const resp = await signupUser(credentials);
      // When REQUIRE_EMAIL_VERIFICATION=true the backend returns token="" until confirmed
      if (!resp.token) {
        return {
          requiresVerification: true,
          message:
            resp.message ||
            "Account created! Please check your email to verify your address before logging in.",
        };
      }
      localStorage.removeItem(LOGGED_OUT_KEY);
      setUser(resp.user);
      setToken(resp.token);
      syncAuthBootAttributes(resp.user);
      localStorage.setItem(TOKEN_KEY, resp.token);
      localStorage.setItem(USER_KEY, JSON.stringify(resp.user));
      closeAuthModal();
      return { requiresVerification: false, message: resp.message };
    } finally {
      setIsLoading(false);
    }
  };

  const loginWithGoogle = async (payload: GoogleAuthPayload) => {
    setIsLoading(true);
    try {
      localStorage.removeItem(LOGGED_OUT_KEY);
      const resp = await apiLoginWithGoogle(payload);
      setUser(resp.user);
      setToken(resp.token);
      syncAuthBootAttributes(resp.user);
      localStorage.setItem(TOKEN_KEY, resp.token);
      localStorage.setItem(USER_KEY, JSON.stringify(resp.user));
      closeAuthModal();
    } finally {
      setIsLoading(false);
    }
  };

  const applySession = useCallback((nextToken: string, nextUser: User) => {
    localStorage.removeItem(LOGGED_OUT_KEY);
    setUser(nextUser);
    setToken(nextToken);
    syncAuthBootAttributes(nextUser);
    localStorage.setItem(TOKEN_KEY, nextToken);
    localStorage.setItem(USER_KEY, JSON.stringify(nextUser));
  }, []);

  const logout = () => {
    if (token) {
      logoutUser(token);
    }
    setToken(null);
    setUser(null);
    syncAuthBootAttributes(null);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.setItem(LOGGED_OUT_KEY, "true");
  };

  const updateProfile = async (data: ProfileUpdatePayload) => {
    if (!token && user) {
      // Local demo mode update
      const updated = { ...user, ...data, updated_at: new Date().toISOString() };
      setUser(updated);
      syncAuthBootAttributes(updated);
      localStorage.setItem(USER_KEY, JSON.stringify(updated));
      return;
    }
    if (!token) return;

    setIsLoading(true);
    try {
      const updated = await updateUserProfile(token, data);
      setUser(updated);
      syncAuthBootAttributes(updated);
      localStorage.setItem(USER_KEY, JSON.stringify(updated));
    } finally {
      setIsLoading(false);
    }
  };

  const setPassword = async (payload: { current_password?: string; new_password: string; confirm_password?: string }) => {
    if (!token) {
      throw new Error("Please sign in again before changing your password.");
    }
    setIsLoading(true);
    try {
      const updated = await setUserPassword(token, payload);
      setUser(updated);
      syncAuthBootAttributes(updated);
      localStorage.setItem(USER_KEY, JSON.stringify(updated));
    } finally {
      setIsLoading(false);
    }
  };

  const deleteAccount = async (payload: { password?: string; confirm_text?: string }) => {
    if (!token) {
      throw new Error("Please sign in again with your password before deleting your account.");
    }
    setIsLoading(true);
    try {
      await deleteUserAccount(token, payload);
      setToken(null);
      setUser(null);
      syncAuthBootAttributes(null);
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      localStorage.setItem(LOGGED_OUT_KEY, "true");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        isReady,
        isAuthenticated: !!user,
        isAuthModalOpen,
        authModalMode,
        authModalReason,
        openAuthModal,
        closeAuthModal,
        login,
        signup,
        loginWithGoogle,
        applySession,
        logout,
        updateProfile,
        setPassword,
        deleteAccount,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
