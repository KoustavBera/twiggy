"use client";

import { useState, type FormEvent } from "react";
import type { OrderingProfile } from "../backend/contracts/profile";
import { GenieMark } from "./icons";

export function AuthScreen({
  onAuthenticated,
}: {
  onAuthenticated: (token: string, profile: OrderingProfile | null) => void;
}) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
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

      const { token } = (await response.json()) as { token: string };
      const profileResponse = await fetch("/api/profile", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!profileResponse.ok) {
        throw new Error("Could not load your ordering profile. Try again.");
      }
      const { profile } = (await profileResponse.json()) as {
        profile: OrderingProfile | null;
      };
      onAuthenticated(token, profile);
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
        {notice && (
          <p className="inline-alert" role="alert">
            {notice}
          </p>
        )}

        <button type="submit" className="btn-primary" disabled={busy}>
          {busy
            ? mode === "login"
              ? "Signing in…"
              : "Creating account…"
            : mode === "login"
              ? "Sign in"
              : "Create account"}
        </button>
      </form>
    </div>
  );
}
