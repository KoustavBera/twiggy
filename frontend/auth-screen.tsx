"use client";

import { Toast } from "./toast";
import { useState, type FormEvent } from "react";
import type { AvatarPreference } from "../backend/contracts/avatar";
import type { OrderingProfile } from "../backend/contracts/profile";
import { setCachedSession } from "./client-cache";
import { GenieMark } from "./icons";

export type AuthUser = {
  id: string;
  email: string | null;
  avatarUrl?: string | null;
};

type SessionPayload = {
  authenticated: boolean;
  user?: AuthUser;
  profile?: OrderingProfile | null;
  avatar?: AvatarPreference;
};

function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.8-2.1-6.8-5H1.2v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.2 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.2a12 12 0 0 0 0 10.8l4-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A11.9 11.9 0 0 0 12 0 12 12 0 0 0 1.2 6.6l4 3.1c1-2.9 3.6-4.9 6.8-4.9Z"
      />
    </svg>
  );
}

function GitHubMark() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.6-4-1.6-.5-1.4-1.3-1.7-1.3-1.7-1.1-.8.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.9 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5Z" />
    </svg>
  );
}

export function AuthScreen({
  onAuthenticated,
  initialNotice = "",
}: {
  onAuthenticated: (
    user: AuthUser,
    profile: OrderingProfile | null,
    avatar?: AvatarPreference,
  ) => void;
  initialNotice?: string;
}) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(initialNotice);
  const [info, setInfo] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice("");
    setInfo("");

    if (mode === "signup" && password.length < 8) {
      setNotice("Use a password with at least 8 characters.");
      return;
    }

    setBusy(true);
    try {
      const endpoint =
        mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      if (response.status === 202) {
        setInfo(
          "Account created. Check your email to confirm, then sign in here.",
        );
        setMode("login");
        setPassword("");
        return;
      }

      if (!response.ok) {
        if (response.status === 401) {
          throw new Error("Check your email and password.");
        }
        if (response.status === 429) {
          throw new Error("Too many attempts. Please wait a moment.");
        }
        throw new Error(
          mode === "login"
            ? "Sign-in unavailable. Try again."
            : "Could not create account. Try a different email or password.",
        );
      }

      const sessionResponse = await fetch("/api/auth/session", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!sessionResponse.ok) {
        throw new Error("Could not load your ordering profile. Try again.");
      }
      const data = (await sessionResponse.json()) as SessionPayload;
      if (!data.authenticated || !data.user) {
        throw new Error("Could not start your session. Please try again.");
      }
      setCachedSession(data);
      onAuthenticated(data.user, data.profile ?? null, data.avatar);
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Authentication unavailable.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-stage">
      <div className="auth-hero">
        <div className="auth-hero-title">
          <GenieMark size={30} />
          <h1>Twiggy Genie</h1>
        </div>
        <p className="auth-hero-sub">
          Your personal food discovery &amp; ordering assistant.
        </p>
      </div>

      <form className="auth-card" onSubmit={handleSubmit}>
        <div className="auth-tabs" role="tablist" aria-label="Account access">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "login"}
            className={`auth-tab${mode === "login" ? " is-active" : ""}`}
            onClick={() => {
              setMode("login");
              setNotice("");
            }}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "signup"}
            className={`auth-tab${mode === "signup" ? " is-active" : ""}`}
            onClick={() => {
              setMode("signup");
              setNotice("");
              setInfo("");
            }}
          >
            Create account
          </button>
        </div>

        <label className="field-group">
          <span>Email</span>
          <input
            type="email"
            name="email"
            autoComplete="username"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </label>

        <label className="field-group">
          <span>Password</span>
          <input
            type="password"
            name="password"
            autoComplete={
              mode === "login" ? "current-password" : "new-password"
            }
            placeholder={
              mode === "login" ? "Enter your password" : "At least 8 characters"
            }
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </label>

        {info && (
          <p className="inline-info" role="status">
            {info}
          </p>
        )}
        {notice && <Toast persistent message={notice} />}

        <button type="submit" className="btn-primary" disabled={busy}>
          {busy
            ? mode === "login"
              ? "Signing in…"
              : "Creating account…"
            : mode === "login"
              ? "Sign in"
              : "Create account"}
        </button>

        <div className="auth-divider" aria-hidden="true">
          <span>or</span>
        </div>

        <div className="oauth-stack">
          <a
            href="/api/auth/oauth?provider=google"
            className="oauth-btn"
            aria-disabled={busy}
          >
            <GoogleMark />
            <span>Continue with Google</span>
          </a>
          <a
            href="/api/auth/oauth?provider=github"
            className="oauth-btn"
            aria-disabled={busy}
          >
            <GitHubMark />
            <span>Continue with GitHub</span>
          </a>
        </div>
      </form>
    </div>
  );
}
